"""Reminders (#32): which Notifications to store, and when.

The worker runs schedule_reminders every minute. A reminder is due from
`target - lead` until the target (a task's deadline, an event's start):
one the scheduler missed while the worker was down is still sent before
its target, never after. It is stored as a notification due now; the
notifications service delivers it (see its docstring).

Nothing is ever stored twice: dedup_key names the reminder, and for a
deadline or a start it carries the time itself, so moving a deadline makes
a new reminder while changing the lead time does not. Only users with a
linked Telegram account and the reminder switched on in their settings
get one; the text is built here, in the user's timezone."""

from datetime import datetime
from typing import Any
from zoneinfo import ZoneInfo

from sqlalchemy import (
    BigInteger,
    ColumnElement,
    Select,
    SQLColumnExpression,
    String,
    cast,
    exists,
    func,
    select,
)
from sqlalchemy.ext.asyncio import AsyncSession

from app.modules.notifications.models import Notification
from app.modules.notifications.service import create_notification
from app.modules.schedule.models import ScheduleEvent
from app.modules.tasks.models import Task, TaskStatus
from app.modules.telegram import bot
from app.modules.telegram.models import TelegramAccount
from app.modules.users.models import UserSettings

TASK_DUE = "task_due"
EVENT_START = "event_start"
MORNING_PLAN = "morning_plan"
EVENING_SUMMARY = "evening_summary"

# Reminders one run stores at most, of each kind; the rest wait a minute.
BATCH = 500

_OPEN = (TaskStatus.TODO, TaskStatus.IN_PROGRESS)


def target_key(type_: str, item_id: int, target: datetime) -> str:
    """task_due:42:1796745600: the item and its time, in whole epoch seconds."""
    return f"{type_}:{item_id}:{int(target.timestamp() // 1)}"


def _sql_key(
    type_: str, item_id: SQLColumnExpression[int], target: SQLColumnExpression[datetime]
) -> ColumnElement[str]:
    """target_key in SQL, to skip reminders already stored."""
    seconds = cast(func.floor(func.extract("epoch", target)), BigInteger)
    return f"{type_}:" + cast(item_id, String) + ":" + cast(seconds, String)


def _due(
    query: Select,
    type_: str,
    user_id: SQLColumnExpression[int],
    item_id: SQLColumnExpression[int],
    target: SQLColumnExpression[datetime],
    lead_minutes: SQLColumnExpression[int],
    limit: int,
) -> Select:
    """The rows of `query` whose reminder is due now and not yet stored, with
    the user's timezone and the database's now."""
    now = func.now()
    stored = exists().where(
        Notification.user_id == user_id,
        Notification.dedup_key == _sql_key(type_, item_id, target),
    )
    return (
        query.add_columns(UserSettings.timezone, now.label("now"))
        .join(UserSettings, UserSettings.user_id == user_id)
        .join(TelegramAccount, TelegramAccount.user_id == user_id)
        .where(
            target > now,
            target - func.make_interval(0, 0, 0, 0, 0, lead_minutes) <= now,
            ~stored,
        )
        .order_by(target)
        .limit(limit)
    )


async def _store(
    session: AsyncSession,
    type_: str,
    user_id: int,
    key: str,
    now: datetime,
    payload: dict[str, Any],
) -> None:
    await create_notification(
        session, user_id=user_id, type=type_, dedup_key=key, scheduled_at=now, payload=payload
    )


async def schedule_task_due(session: AsyncSession, limit: int = BATCH) -> int:
    """Store the deadline reminders now due; returns how many were found.
    Does not commit."""
    query = _due(
        select(Task).where(Task.status.in_(_OPEN), UserSettings.remind_task_due),
        TASK_DUE,
        Task.user_id,
        Task.id,
        Task.due_at,  # type: ignore[arg-type]  # nullable; NULL > now() is never true
        UserSettings.task_due_lead_minutes,
        limit,
    )
    rows = (await session.execute(query)).all()
    for task, zone, now in rows:
        assert task.due_at is not None
        await _store(
            session,
            TASK_DUE,
            task.user_id,
            target_key(TASK_DUE, task.id, task.due_at),
            now,
            {
                "text": bot.task_due_text(task, now.astimezone(ZoneInfo(zone))),
                "task_id": task.id,
                "due_at": task.due_at.isoformat(),
            },
        )
    return len(rows)


async def schedule_event_start(session: AsyncSession, limit: int = BATCH) -> int:
    """Store the event reminders now due; returns how many were found.
    Does not commit."""
    query = _due(
        select(ScheduleEvent).where(UserSettings.remind_event_start),
        EVENT_START,
        ScheduleEvent.user_id,
        ScheduleEvent.id,
        ScheduleEvent.start_time,
        UserSettings.event_start_lead_minutes,
        limit,
    )
    rows = (await session.execute(query)).all()
    for event, zone, now in rows:
        await _store(
            session,
            EVENT_START,
            event.user_id,
            target_key(EVENT_START, event.id, event.start_time),
            now,
            {
                "text": bot.event_start_text(event, now.astimezone(ZoneInfo(zone))),
                "event_id": event.id,
                "start_time": event.start_time.isoformat(),
            },
        )
    return len(rows)
