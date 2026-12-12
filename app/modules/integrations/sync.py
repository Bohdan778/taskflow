"""One-way sync of schedule events to the user's Google Calendar (#39).

TaskFlow is the source: events go to the primary calendar of the connected
Google account; nothing comes back.

The schedule never waits for Google. Each write of an event calls
mark_changed in its own transaction, which leaves a job (CalendarSyncJob)
for users with a Google integration. The worker runs sync_due: it claims due
jobs, gets an access token for each user, and writes each event to Google.
Whatever Google answers, the events in TaskFlow stay as they are.

- Ids. An event's Google id is chosen here (new_event_id) and stored in
  schedule_events.external_event_id before Google is asked, so sending an
  event again after a lost answer updates it instead of adding a second one.
- Changes during a sync. A sync reads the event, then talks to Google
  outside any transaction. A change meanwhile bumps the job's version; the
  sync only removes the job it read, so the change goes out next round.
- Deletes. The job keeps the Google id of a deleted event. delete_event in
  the schedule reads it under the event's row lock, which also waits for a
  sync assigning an id, so a delete never misses the id.
- Failures. One that may pass (no answer, 5xx, rate limits, the Calendar API
  switched off) is retried after retry_delay, as long as it takes: an
  outage of Google or of the server's network loses no change. One Google
  refuses outright (any other 4xx) drops the job; the event's next change
  sends it again. integrations.last_error says what went wrong, and stays
  until a round sends something while no job waits for a retry. A refresh token Google no
  longer takes (revoked, expired, permission removed) or one that does not
  decrypt marks the integration reconnect_required: its jobs wait, and
  connecting again (enqueue_upcoming) makes them due.
- Several workers. Claiming sets a job's claimed_until LEASE ahead in a
  committed transaction, so others skip it until the sync that took it lets
  it go. A change does not let it go (it only makes it due): a second sync
  writing the newer event could otherwise finish first and be overwritten
  by the first one's older write.

Times come from the database clock."""

import base64
import logging
import secrets
from dataclasses import dataclass
from datetime import datetime, timedelta
from typing import Any

from sqlalchemy import String, and_, case, delete, exists, func, literal, or_, select, update
from sqlalchemy.dialects.postgresql import Insert, insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.encryption import DecryptionError, decrypt
from app.modules.integrations import google
from app.modules.integrations.models import (
    GOOGLE_CALENDAR,
    CalendarSyncJob,
    Integration,
    IntegrationStatus,
)
from app.modules.schedule.models import ScheduleEvent

logger = logging.getLogger(__name__)

SYNC_BATCH = 50  # jobs one sync_due takes at most
# How long a claimed job is left to the sync that took it. Longer than a
# batch takes: each event is a request or three of at most 10 s.
LEASE = timedelta(minutes=10)
RETRY_BASE = timedelta(minutes=1)  # then 2, 4, ... minutes
MAX_RETRY_DELAY = timedelta(hours=1)  # from the 8th failure on, once an hour
_ERROR_MAX = 1000


def retry_delay(attempts: int) -> timedelta:
    """The wait before the next attempt after `attempts` failed ones."""
    return min(RETRY_BASE * 2 ** min(attempts - 1, 16), MAX_RETRY_DELAY)


def new_event_id() -> str:
    """A Google event id: base32hex (0-9, a-v), 32 characters."""
    return base64.b32hexencode(secrets.token_bytes(20)).decode().lower()


# --- queueing: called in the schedule's own transactions -------------------


def _reset_on_conflict(statement: Insert) -> Insert:
    """A job that exists is due again from the start, as a new version."""
    return statement.on_conflict_do_update(
        constraint="uq_calendar_sync_jobs_event_id",
        set_={
            "version": CalendarSyncJob.version + 1,
            "attempts": 0,
            "next_attempt_at": func.now(),
            "last_error": None,
            "external_event_id": func.coalesce(
                statement.excluded.external_event_id, CalendarSyncJob.external_event_id
            ),
        },
    )


async def mark_changed(
    session: AsyncSession, user_id: int, event_id: int, external_event_id: str | None = None
) -> None:
    """Queue the event for the user's Google Calendar, if they connected one.
    For a deleted event, external_event_id is its Google id, if it had one.
    Does not commit: the job is saved with the change or not at all."""
    connected = exists().where(
        Integration.user_id == user_id, Integration.provider == GOOGLE_CALENDAR
    )
    rows = select(literal(user_id), literal(event_id), literal(external_event_id, String)).where(
        connected
    )
    await session.execute(
        _reset_on_conflict(
            insert(CalendarSyncJob).from_select(["user_id", "event_id", "external_event_id"], rows)
        )
    )


async def enqueue_upcoming(session: AsyncSession, user_id: int) -> None:
    """On connecting: queue the user's events that have not ended, and make
    every job already waiting due now. Past events are not sent, unless they
    change. Does not commit."""
    await session.execute(
        update(CalendarSyncJob)
        .where(CalendarSyncJob.user_id == user_id)
        .values(attempts=0, next_attempt_at=func.now(), last_error=None)
    )
    rows = select(ScheduleEvent.user_id, ScheduleEvent.id).where(
        ScheduleEvent.user_id == user_id, ScheduleEvent.end_time > func.now()
    )
    await session.execute(
        _reset_on_conflict(insert(CalendarSyncJob).from_select(["user_id", "event_id"], rows))
    )


async def forget_jobs(session: AsyncSession, user_id: int) -> None:
    """On disconnecting: nothing more goes to Google. Does not commit."""
    await session.execute(delete(CalendarSyncJob).where(CalendarSyncJob.user_id == user_id))


# --- the sync: run by the worker -------------------------------------------


@dataclass(frozen=True)
class _Job:
    id: int
    user_id: int
    event_id: int
    version: int
    attempts: int
    external_event_id: str | None
    claimed_until: datetime | None  # this sync's claim, to let go of only that


@dataclass(frozen=True)
class _Event:
    id: int
    title: str
    description: str | None
    start_time: datetime
    end_time: datetime
    external_event_id: str


class _Outcome:
    """What a user's round did, for their integration row."""

    def __init__(self) -> None:
        self.synced = 0
        self.error: str | None = None
        # The access is gone: last_error says so, and nothing else may touch it.
        self.revoked = False


async def sync_due(session: AsyncSession, limit: int = SYNC_BATCH, max_batches: int = 1) -> int:
    """Send due jobs to Google, in batches of `limit`, until one is not full
    or after max_batches; returns how many went through. Commits as it
    goes, and holds no transaction while Google answers."""
    synced = 0
    for _ in range(max_batches):
        claimed, batch_synced = await _sync_batch(session, limit)
        synced += batch_synced
        if claimed < limit:
            break
    return synced


async def _sync_batch(session: AsyncSession, limit: int) -> tuple[int, int]:
    """One batch: how many jobs it claimed, and how many went through."""
    jobs = await _claim(session, limit)
    await session.commit()
    by_user: dict[int, list[_Job]] = {}
    for job in jobs:
        by_user.setdefault(job.user_id, []).append(job)
    synced = 0
    for user_id, user_jobs in by_user.items():
        synced += await _sync_user(session, user_id, user_jobs)
    return len(jobs), synced


async def _claim(session: AsyncSession, limit: int) -> list[_Job]:
    """Due jobs of connected users that no other sync holds, each held for
    LEASE. Jobs another sync is claiming right now are skipped."""
    picked = (
        select(CalendarSyncJob.id)
        .join(
            Integration,
            and_(
                Integration.user_id == CalendarSyncJob.user_id,
                Integration.provider == GOOGLE_CALENDAR,
            ),
        )
        .where(
            Integration.status == IntegrationStatus.CONNECTED,
            CalendarSyncJob.next_attempt_at <= func.now(),
            or_(
                CalendarSyncJob.claimed_until.is_(None),
                CalendarSyncJob.claimed_until <= func.now(),
            ),
        )
        .order_by(CalendarSyncJob.next_attempt_at, CalendarSyncJob.id)
        .limit(limit)
        .with_for_update(of=CalendarSyncJob, skip_locked=True)
        .cte("picked")
    )
    rows = await session.execute(
        update(CalendarSyncJob)
        .where(CalendarSyncJob.id.in_(select(picked.c.id)))
        .values(claimed_until=func.now() + LEASE)
        .returning(
            CalendarSyncJob.id,
            CalendarSyncJob.user_id,
            CalendarSyncJob.event_id,
            CalendarSyncJob.version,
            CalendarSyncJob.attempts,
            CalendarSyncJob.external_event_id,
            CalendarSyncJob.claimed_until,
        )
    )
    jobs = [_Job(*row) for row in rows]
    return sorted(jobs, key=lambda job: job.id)


async def _sync_user(session: AsyncSession, user_id: int, jobs: list[_Job]) -> int:
    integration = (
        await session.execute(
            select(Integration.id, Integration.encrypted_refresh_token).where(
                Integration.user_id == user_id,
                Integration.provider == GOOGLE_CALENDAR,
                Integration.status == IntegrationStatus.CONNECTED,
            )
        )
    ).one_or_none()
    await session.commit()
    if integration is None:  # disconnected or broken since the claim
        await _let_go(session, jobs)
        return 0
    # Every write to the integration names the token this round used: one
    # that a reconnect replaced meanwhile is left alone.
    token_used = integration.encrypted_refresh_token
    outcome = _Outcome()
    try:
        access_token = await google.refresh_access_token(decrypt(token_used))
    except (DecryptionError, google.AccessRevoked) as exc:
        await _reconnect_required(session, user_id, integration.id, token_used, exc)
        await _let_go(session, jobs)
        return 0
    except google.GoogleError as exc:
        for job in jobs:
            await _failed(session, job, exc, outcome)
        await _record(session, integration.id, token_used, outcome)
        return 0
    for index, job in enumerate(jobs):
        try:
            await _sync_job(session, user_id, job, access_token)
        except google.AccessRevoked as exc:
            await _reconnect_required(session, user_id, integration.id, token_used, exc)
            await _let_go(session, jobs[index:])
            outcome.revoked = True
            break
        except google.GoogleError as exc:
            await _failed(session, job, exc, outcome)
        except Exception as exc:
            # A bug or a surprise: it holds up this event only, retried like
            # a passing failure, instead of the whole batch until the lease ends.
            await session.rollback()
            logger.exception(
                "Google Calendar: event %s of user %s failed unexpectedly", job.event_id, user_id
            )
            unexpected = google.GoogleError(f"unexpected error: {type(exc).__name__}")
            await _failed(session, job, unexpected, outcome)
        else:
            await _done(session, job)
            outcome.synced += 1
        await session.commit()
    await _record(session, integration.id, token_used, outcome)
    return outcome.synced


async def _sync_job(session: AsyncSession, user_id: int, job: _Job, access_token: str) -> None:
    event = await _event_to_send(session, user_id, job.event_id)
    if event is None:  # deleted
        if job.external_event_id is not None:
            await google.delete_event(access_token, job.external_event_id)
        return
    try:
        await google.put_event(access_token, event.external_event_id, _google_event(event))
    except google.IdUnusable:
        external_event_id = await _replace_id(session, event)
        if external_event_id is not None:
            await google.put_event(access_token, external_event_id, _google_event(event))


async def _event_to_send(session: AsyncSession, user_id: int, event_id: int) -> _Event | None:
    """The event as it is now, with its Google id, assigned here if it has
    none yet; None if it is deleted. Commits: the id is saved before Google
    hears of it, and delete_event, which locks the row, sees it."""
    query = select(ScheduleEvent).where(
        ScheduleEvent.id == event_id, ScheduleEvent.user_id == user_id
    )
    event = await session.scalar(query.execution_options(populate_existing=True))
    if event is not None and event.external_event_id is None:
        await session.execute(
            update(ScheduleEvent)
            .where(ScheduleEvent.id == event_id, ScheduleEvent.external_event_id.is_(None))
            .values(external_event_id=new_event_id())
            .execution_options(synchronize_session=False)
        )
        event = await session.scalar(query.execution_options(populate_existing=True))
    snapshot = None
    if event is not None:
        assert event.external_event_id is not None
        snapshot = _Event(
            id=event.id,
            title=event.title,
            description=event.description,
            start_time=event.start_time,
            end_time=event.end_time,
            external_event_id=event.external_event_id,
        )
    await session.commit()
    return snapshot


async def _replace_id(session: AsyncSession, event: _Event) -> str | None:
    """Give the event a new Google id in place of one Google will not take
    again; None if the event was deleted or got another id meanwhile."""
    new_id = new_event_id()
    replaced = await session.scalar(
        update(ScheduleEvent)
        .where(
            ScheduleEvent.id == event.id,
            ScheduleEvent.external_event_id == event.external_event_id,
        )
        .values(external_event_id=new_id)
        .returning(ScheduleEvent.id)
        .execution_options(synchronize_session=False)
    )
    await session.commit()
    return new_id if replaced is not None else None


def _google_event(event: _Event) -> dict[str, Any]:
    """The whole event as Google stores it: a write replaces what is there."""
    return {
        "summary": event.title,
        "description": event.description or "",
        "start": {"dateTime": event.start_time.isoformat()},
        "end": {"dateTime": event.end_time.isoformat()},
        "status": "confirmed",
        "extendedProperties": {"private": {"taskflowEventId": str(event.id)}},
    }


def _same_version(job: _Job):
    return and_(CalendarSyncJob.id == job.id, CalendarSyncJob.version == job.version)


async def _let_go(session: AsyncSession, jobs: list[_Job]) -> None:
    """End this sync's claim on the jobs, if it still holds them: one whose
    event changed meanwhile is due, and the next sync takes it. Commits."""
    for job in jobs:
        await session.execute(
            update(CalendarSyncJob)
            .where(
                CalendarSyncJob.id == job.id,
                CalendarSyncJob.claimed_until == job.claimed_until,
            )
            .values(claimed_until=None)
        )
    await session.commit()


async def _done(session: AsyncSession, job: _Job) -> None:
    """Remove the job, unless the event changed since it was read: then the
    job is let go, for the next sync to send the change."""
    removed = await session.execute(delete(CalendarSyncJob).where(_same_version(job)))
    if removed.rowcount == 0:  # type: ignore[attr-defined]
        await _let_go(session, [job])


async def _failed(
    session: AsyncSession, job: _Job, exc: google.GoogleError, outcome: _Outcome
) -> None:
    """Retry the job later, or give it up. A job whose event changed
    meanwhile is due again from scratch, so it is left alone. Commits."""
    error = str(exc)[:_ERROR_MAX]
    outcome.error = error
    attempts = job.attempts + 1
    if isinstance(exc, google.Refused):
        logger.warning(
            "Google Calendar: event %s of user %s refused, not retried: %s",
            job.event_id,
            job.user_id,
            error,
        )
        result = await session.execute(delete(CalendarSyncJob).where(_same_version(job)))
    else:
        logger.info(
            "Google Calendar: event %s of user %s not synced, retrying: %s",
            job.event_id,
            job.user_id,
            error,
        )
        result = await session.execute(
            update(CalendarSyncJob)
            .where(_same_version(job))
            .values(
                attempts=attempts,
                next_attempt_at=func.now() + retry_delay(attempts),
                last_error=error,
                claimed_until=None,
            )
        )
    if result.rowcount == 0:  # type: ignore[attr-defined]
        await _let_go(session, [job])
    await session.commit()


async def _reconnect_required(
    session: AsyncSession, user_id: int, integration_id: int, token_used: str, exc: Exception
) -> None:
    """Stop syncing for the user until they connect again; their jobs wait
    (connecting again makes them due). Commits."""
    logger.warning("Google Calendar: user %s has to connect again: %s", user_id, exc)
    await session.execute(
        update(Integration)
        .where(Integration.id == integration_id, Integration.encrypted_refresh_token == token_used)
        .values(
            status=IntegrationStatus.RECONNECT_REQUIRED,
            last_error="TaskFlow no longer has access to the Google Calendar",
        )
    )
    await session.commit()


async def _record(
    session: AsyncSession, integration_id: int, token_used: str, outcome: _Outcome
) -> None:
    """When the round sent something, and what failed, if anything. The
    error is cleared only by a round that sent something while none of the
    user's jobs waits for a retry. Commits."""
    values: dict[str, Any] = {}
    if outcome.synced:
        values["last_synced_at"] = func.now()
    if outcome.revoked:
        pass
    elif outcome.error is not None:
        values["last_error"] = outcome.error
    elif outcome.synced:
        retrying = exists().where(
            CalendarSyncJob.user_id == Integration.user_id,
            CalendarSyncJob.last_error.is_not(None),
        )
        values["last_error"] = case((retrying, Integration.last_error), else_=None)
    if values:
        await session.execute(
            update(Integration)
            .where(
                Integration.id == integration_id,
                Integration.encrypted_refresh_token == token_used,
            )
            .values(**values)
        )
    await session.commit()
