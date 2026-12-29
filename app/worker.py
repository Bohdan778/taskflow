"""Background worker (#29): Celery on Redis (settings.REDIS_URL).

    celery -A app.worker:celery_app worker -B

Windows refuses -B, so there beat is a process of its own:

    celery -A app.worker:celery_app worker --pool=solo
    celery -A app.worker:celery_app beat

It logs like the API (#230, app/core/log_config.py): LOG_FORMAT and LOG_LEVEL
from the settings, not --loglevel.

-B runs beat in the worker: every ARCHIVE_INTERVAL it archives the tasks
finished on an earlier day and the open ones whose deadline day is over
(app/modules/tasks/service.py), every SCHEDULE_INTERVAL it stores the reminders
that came due (#32, app/modules/reminders), every DISPATCH_INTERVAL it
queues the due notifications, and a deliver task sends each: to the user's linked Telegram
chat when the bot is configured (TELEGRAM_BOT_TOKEN and _USERNAME), else to
the log, and emails (#208, app/modules/mail) over SMTP. Every
CALENDAR_SYNC_INTERVAL it copies changed events to the users' Google
Calendars (#39, app/modules/integrations/sync.py), when Google is configured.
Every AI_USAGE_PURGE_INTERVAL it deletes the record of questions to the
assistant older than AI_USAGE_RETENTION_DAYS (#37, app/modules/ai).
Several workers with -B are safe (dispatch skips rows another one has locked,
the sync jobs another one holds), only wasteful.

The tasks are thin: the notifications service decides, in the database,
what is sent and when (see its docstring). Each task runs its coroutine in
its own event loop with its own engine: Celery tasks are synchronous, and a
pooled connection must not outlive the loop that opened it.

Every HEARTBEAT_INTERVAL a heartbeat task writes a Redis key that lives
HEARTBEAT_TTL (app/modules/health/service.py): GET /health/ready reports the
worker as down when no worker has taken that task for a while (#229).

Health check: celery -A app.worker:celery_app inspect ping -d <node>, where
<node> is the worker's --hostname: worker@$HOSTNAME in docker-compose.yml
(--hostname=worker@%h), celery@<host> by default. Without -d any worker
that answers counts.
"""

import asyncio
import logging
from collections.abc import Awaitable, Callable
from contextvars import Token
from datetime import timedelta
from typing import TypeVar

from celery import Celery
from celery.signals import setup_logging, task_postrun, task_prerun, worker_ready
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker
from sqlalchemy.pool import NullPool

from app.core.config import settings
from app.core.database import make_engine
from app.core.log_config import configure_logging
from app.core.request_context import request_id_var
from app.modules.ai import service as ai_service
from app.modules.health import service as health_service
from app.modules.integrations import sync as calendar_sync
from app.modules.mail import channel as mail_channel
from app.modules.mail import sender as mail_sender
from app.modules.notifications import channels, service
from app.modules.notifications.models import Notification
from app.modules.reminders import service as reminders
from app.modules.tasks import service as task_service
from app.modules.telegram.network import make_bot

logger = logging.getLogger(__name__)

T = TypeVar("T")

# How late a notification may be sent, at most (plus the time to send it).
DISPATCH_INTERVAL = timedelta(seconds=15)
# Batches one tick dispatches at most; the rest wait for the next tick.
MAX_BATCHES_PER_TICK = 10
# How often reminders that came due are stored (#32): one goes out at most
# this much plus DISPATCH_INTERVAL after its time.
SCHEDULE_INTERVAL = timedelta(seconds=60)
# How often changed events are copied to Google Calendar: a change shows up
# there about this much later.
CALENDAR_SYNC_INTERVAL = timedelta(seconds=30)
# Batches of calendar_sync.SYNC_BATCH one run sends at most: a user who just
# connected with many upcoming events holds the others up less.
CALENDAR_SYNC_MAX_BATCHES = 4

# How often the record of questions to the assistant older than
# AI_USAGE_RETENTION_DAYS is deleted (#37).
AI_USAGE_PURGE_INTERVAL = timedelta(hours=1)
# How often finished and overdue tasks are archived: a user's tasks are put
# away at most this much after their midnight.
ARCHIVE_INTERVAL = timedelta(minutes=5)

celery_app = Celery("taskflow", broker=settings.REDIS_URL)
celery_app.conf.update(
    timezone="UTC",
    task_ignore_result=True,  # no result backend: the outcome is in the notifications table
    # Ack after the task, and give the message back if the worker dies:
    # another worker runs it again, and the status guards make that harmless.
    task_acks_late=True,
    task_reject_on_worker_lost=True,
    worker_prefetch_multiplier=1,
    broker_connection_retry_on_startup=True,
    beat_schedule={
        "dispatch-due-notifications": {
            "task": "notifications.dispatch_due",
            "schedule": DISPATCH_INTERVAL.total_seconds(),
            # A tick a stopped worker missed is dropped, not piled up.
            "options": {"expires": DISPATCH_INTERVAL.total_seconds()},
        },
        "schedule-reminders": {
            "task": "reminders.schedule",
            "schedule": SCHEDULE_INTERVAL.total_seconds(),
            "options": {"expires": SCHEDULE_INTERVAL.total_seconds()},
        },
        "archive-tasks": {
            "task": "tasks.archive",
            "schedule": ARCHIVE_INTERVAL.total_seconds(),
            "options": {"expires": ARCHIVE_INTERVAL.total_seconds()},
        },
        "worker-heartbeat": {
            "task": "worker.heartbeat",
            "schedule": health_service.HEARTBEAT_INTERVAL.total_seconds(),
            "options": {"expires": health_service.HEARTBEAT_INTERVAL.total_seconds()},
        },
        "sync-google-calendar": {
            "task": "calendar.sync",
            "schedule": CALENDAR_SYNC_INTERVAL.total_seconds(),
            "options": {"expires": CALENDAR_SYNC_INTERVAL.total_seconds()},
        },
        "purge-ai-usage": {
            "task": "ai.purge_usage",
            "schedule": AI_USAGE_PURGE_INTERVAL.total_seconds(),
            "options": {"expires": AI_USAGE_PURGE_INTERVAL.total_seconds()},
        },
    },
)


async def with_session(fn: Callable[[AsyncSession], Awaitable[T]]) -> T:
    engine = make_engine(poolclass=NullPool)
    try:
        async with async_sessionmaker(engine, expire_on_commit=False)() as session:
            return await fn(session)
    finally:
        await engine.dispose()


async def _dispatch_batch(session: AsyncSession) -> list[int]:
    await service.fail_interrupted(session)
    ids = await service.dispatch_due(session, service.DISPATCH_BATCH)
    await session.commit()
    return ids


def enqueue_delivery(notification_id: int) -> None:
    deliver_notification.delay(notification_id)


@celery_app.task(name="worker.heartbeat")
def heartbeat() -> None:
    """Tell /health/ready that a worker is taking tasks off the queue."""
    client = health_service.sync_redis_client()
    try:
        health_service.record_heartbeat(client)
    finally:
        client.close()


@celery_app.task(name="notifications.dispatch_due")
def dispatch_due_notifications() -> int:
    """Queue the due notifications, batch by batch; returns how many.
    Each batch is committed before its ids are enqueued, so a worker that
    takes an id at once finds the row queued. If enqueueing fails, the rows
    stay queued and are dispatched again after service.QUEUED_TIMEOUT."""
    total = 0
    for _ in range(MAX_BATCHES_PER_TICK):
        ids = asyncio.run(with_session(_dispatch_batch))
        for notification_id in ids:
            enqueue_delivery(notification_id)
        total += len(ids)
        if len(ids) < service.DISPATCH_BATCH:
            break
    return total


@setup_logging.connect
def use_app_logging(**_: object) -> None:
    """Celery leaves its logging to this receiver: the worker logs in the
    app's format and LOG_LEVEL (#230), not by --loglevel."""
    configure_logging()


# The id each running task replaced, by task id: put back when it ends.
_task_id_tokens: dict[str, Token[str | None]] = {}


@task_prerun.connect
def log_task_id(task_id: str | None = None, **_: object) -> None:
    """The task's lines carry its id as their request id (#230)."""
    if task_id is not None:
        _task_id_tokens[task_id] = request_id_var.set(task_id)


@task_postrun.connect
def forget_task_id(task_id: str | None = None, **_: object) -> None:
    """Put back the id from before the task: a task run eagerly inside a
    request leaves the request its id."""
    token = _task_id_tokens.pop(task_id, None) if task_id is not None else None
    if token is not None:
        request_id_var.reset(token)


@worker_ready.connect
def warn_without_bot(**_: object) -> None:
    """Say at start that this worker makes no reminders, or sends no emails:
    users would otherwise get none with nothing in the log to tell why."""
    if not settings.telegram_enabled:
        logger.warning(
            "TELEGRAM_BOT_TOKEN or TELEGRAM_BOT_USERNAME is not set: no reminders "
            "will be made or sent from this worker"
        )
    if not settings.mail_enabled:
        logger.warning(
            "SMTP_HOST is not set: no email (address confirmation, password reset) "
            "will be sent from this worker"
        )


async def _schedule(session: AsyncSession) -> int:
    stored = await reminders.schedule_reminders(session)
    await session.commit()
    return stored


@celery_app.task(name="reminders.schedule")
def schedule_reminders() -> int:
    """Store the reminders that came due; the dispatcher sends them.
    Two runs at once store each reminder once (its dedup_key)."""
    return asyncio.run(with_session(_schedule))


async def _archive(session: AsyncSession) -> int:
    total = 0
    for user_id in await task_service.users_to_archive(session):
        # One transaction per user: a board lock is held only for its tasks.
        total += await task_service.archive_user_tasks(session, user_id)
        await session.commit()
    return total


@celery_app.task(name="tasks.archive")
def archive_tasks() -> int:
    """Archive the tasks finished on an earlier day and the open ones whose
    deadline day is over, in each user's timezone; returns how many."""
    return asyncio.run(with_session(_archive))


@celery_app.task(name="ai.purge_usage")
def purge_ai_usage() -> int:
    """Delete the questions to the assistant older than
    AI_USAGE_RETENTION_DAYS (#37); returns how many."""
    return asyncio.run(with_session(ai_service.purge_old_usage))


@celery_app.task(name="calendar.sync")
def sync_google_calendar() -> int:
    """Copy a batch of changed events to Google Calendar; returns how many
    went through. The rest wait for the next run."""
    if not settings.google_enabled:
        return 0
    return asyncio.run(
        with_session(
            lambda session: calendar_sync.sync_due(session, max_batches=CALENDAR_SYNC_MAX_BATCHES)
        )
    )


async def _deliver(notification_id: int) -> service.DeliveryOutcome:
    """Emails over SMTP (#208); the rest through Telegram when a bot is
    configured (#32), else to the log."""
    engine = make_engine(poolclass=NullPool)
    sessions = async_sessionmaker(engine, expire_on_commit=False)
    bot = make_bot() if settings.telegram_enabled else None
    try:
        other = (
            channels.send
            if bot is None
            else channels.telegram_channel(sessions, bot, is_current=reminders.still_current)
        )
        mail = mail_channel.mail_channel(sessions, mail_sender.send)

        async def send(notification: Notification) -> None:
            await (mail if mail_channel.is_mail(notification) else other)(notification)

        async with sessions() as session:
            return await service.deliver(session, notification_id, send)
    finally:
        if bot is not None:
            await bot.session.close()
        await engine.dispose()


@celery_app.task(name="notifications.deliver")
def deliver_notification(notification_id: int) -> str:
    """Send one queued notification; returns the service.DeliveryOutcome."""
    return asyncio.run(_deliver(notification_id)).value
