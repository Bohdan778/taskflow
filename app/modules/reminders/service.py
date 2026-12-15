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
get one; the text is built here, in the user's timezone.

The morning plan goes out at work_day_start and the evening summary at
work_day_end (00:00 as the end is the midnight after the day), local time,
on work_days only, within DIGEST_GRACE: a digest the worker missed by more
is dropped, since a morning plan at noon helps nobody. Their key is the
local day they are about. The habit reminder (#201) is one more such
digest, at habit_reminder_time every day, and only when some habit due
that day is not yet marked."""

import enum
import logging
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from datetime import UTC, date, datetime, time, timedelta
from functools import partial
from typing import Any
from zoneinfo import ZoneInfo, ZoneInfoNotFoundError

from sqlalchemy import (
    BigInteger,
    ColumnElement,
    Select,
    SQLColumnExpression,
    String,
    cast,
    exists,
    func,
    or_,
    select,
)
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.modules.habits import service as habits_service
from app.modules.habits.schemas import HabitWithLogs
from app.modules.notifications.models import Notification
from app.modules.notifications.service import create_notification
from app.modules.schedule.models import ScheduleEvent
from app.modules.tasks import service as task_service
from app.modules.tasks.models import OPEN_STATUSES, Task
from app.modules.telegram import bot
from app.modules.telegram.models import TelegramAccount
from app.modules.users.models import MAX_LEAD_MINUTES, UserSettings
from app.modules.users.service import MIDNIGHT

logger = logging.getLogger(__name__)

TASK_DUE = "task_due"
EVENT_START = "event_start"
MORNING_PLAN = "morning_plan"
EVENING_SUMMARY = "evening_summary"
HABIT_REMINDER = "habit_reminder"

# Reminders one run stores at most, of each kind; the rest wait a minute.
BATCH = 500
# How late a morning plan or an evening summary may still go out.
DIGEST_GRACE = timedelta(hours=1)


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
            # Implied by the next line, as no lead is longer, but on the
            # column itself: the index reads only the next day (#172).
            target <= now + func.make_interval(0, 0, 0, 0, 0, MAX_LEAD_MINUTES),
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
    payload: Callable[[], Awaitable[dict[str, Any]]],
) -> int:
    """Build the payload and store the reminder, in a savepoint: one that
    fails (a timezone the system lacks, a text that cannot be built) is
    logged and skipped, and the rest of the run goes on. 1 if stored."""
    try:
        async with session.begin_nested():
            await create_notification(
                session,
                user_id=user_id,
                type=type_,
                dedup_key=key,
                scheduled_at=now,
                payload=await payload(),
            )
    except DBAPIError as e:
        if e.connection_invalidated:
            raise  # the database is gone, not this reminder: the run stops
        # Only the error's class: its message carries the statement's
        # parameters, the payload, which is the user's content.
        logger.error(
            "%s reminder %s for user %s failed: %s",
            type_,
            key,
            user_id,
            type(e.orig or e).__name__,
        )
        return 0
    except Exception:
        logger.exception("%s reminder %s for user %s failed", type_, key, user_id)
        return 0
    return 1


async def _task_payload(task: Task, zone: str, now: datetime) -> dict[str, Any]:
    assert task.due_at is not None
    return {
        "text": bot.task_due_text(task, now.astimezone(ZoneInfo(zone))),
        "parse_mode": bot.HTML,
        "task_id": task.id,
        "due_at": task.due_at.isoformat(),
        # Not sent once the deadline passed (a retry can run late, #171).
        "expires_at": task.due_at.isoformat(),
    }


async def _event_payload(event: ScheduleEvent, zone: str, now: datetime) -> dict[str, Any]:
    return {
        "text": bot.event_start_text(event, now.astimezone(ZoneInfo(zone))),
        "parse_mode": bot.HTML,
        "event_id": event.id,
        "start_time": event.start_time.isoformat(),
        "expires_at": event.start_time.isoformat(),
    }


def task_due_candidates(limit: int) -> Select:
    """The open tasks whose deadline reminder is due and not yet stored."""
    return _due(
        select(Task).where(
            Task.status.in_(OPEN_STATUSES),
            task_service.visible_tasks(),
            UserSettings.remind_task_due,
        ),
        TASK_DUE,
        Task.user_id,
        Task.id,
        Task.due_at,  # type: ignore[arg-type]  # nullable; NULL > now() is never true
        UserSettings.task_due_lead_minutes,
        limit,
    )


def event_start_candidates(limit: int) -> Select:
    """The events whose start reminder is due and not yet stored."""
    return _due(
        select(ScheduleEvent).where(UserSettings.remind_event_start),
        EVENT_START,
        ScheduleEvent.user_id,
        ScheduleEvent.id,
        ScheduleEvent.start_time,
        UserSettings.event_start_lead_minutes,
        limit,
    )


async def schedule_task_due(session: AsyncSession, limit: int = BATCH) -> int:
    """Store the deadline reminders now due; returns how many. Does not commit."""
    query = task_due_candidates(limit)
    stored = 0
    for task, zone, now in (await session.execute(query)).all():
        assert task.due_at is not None
        stored += await _store(
            session,
            TASK_DUE,
            task.user_id,
            target_key(TASK_DUE, task.id, task.due_at),
            now,
            partial(_task_payload, task, zone, now),
        )
    return stored


async def schedule_event_start(session: AsyncSession, limit: int = BATCH) -> int:
    """Store the event reminders now due; returns how many. Does not commit."""
    query = event_start_candidates(limit)
    stored = 0
    for event, zone, now in (await session.execute(query)).all():
        stored += await _store(
            session,
            EVENT_START,
            event.user_id,
            target_key(EVENT_START, event.id, event.start_time),
            now,
            partial(_event_payload, event, zone, now),
        )
    return stored


def _at(day: date, at: time, zone: ZoneInfo) -> datetime:
    """The local time `at` on `day`, as the UTC instant."""
    return datetime.combine(day, at, tzinfo=zone).astimezone(UTC)


def _day_end(day: date, end: time, zone: ZoneInfo) -> datetime:
    """When the working day `day` ends: 00:00 is the midnight after it."""
    return _at(day + timedelta(days=1), MIDNIGHT, zone) if end == MIDNIGHT else _at(day, end, zone)


async def _digest(
    session: AsyncSession,
    type_: str,
    user_id: int,
    day: date,
    now: datetime,
    text: Callable[..., Awaitable[str]],
    habits: Callable[[], Awaitable[list[HabitWithLogs]]] | None = None,
    *,
    only_with_habits: bool = False,
    any_habits: Callable[[], Awaitable[bool]] | None = None,
) -> int:
    """Store the digest of `day` unless it is stored already; 1 if it was not.
    The text is built only for a digest not stored yet. `habits`: the habits
    its buttons mark (#201), stored for the channel to draw them; the text
    gets the same list as unmarked=, so it is read once (#279). With
    only_with_habits, nothing is stored without any; `any_habits`, a cheap
    check that there are some, runs first (#279)."""
    key = f"{type_}:{day.isoformat()}"
    stored = await session.scalar(
        select(exists().where(Notification.user_id == user_id, Notification.dedup_key == key))
    )
    if stored:
        return 0
    marked: list[HabitWithLogs] | None = None
    if habits is not None:
        try:
            if only_with_habits and any_habits is not None and not await any_habits():
                return 0
            marked = await habits()
        except Exception:
            logger.exception("%s for user %s failed", key, user_id)
            return 0
    if only_with_habits and not marked:
        return 0

    async def payload() -> dict[str, Any]:
        payload: dict[str, Any] = {
            "text": await (text() if marked is None else text(unmarked=marked)),
            "parse_mode": bot.HTML,
            "day": day.isoformat(),
        }
        if marked is not None:
            payload["habits"] = bot.digest_habits(marked)
        return payload

    return await _store(session, type_, user_id, key, now, payload)


async def schedule_digests(session: AsyncSession, now: datetime) -> int:
    """Store the morning plans and evening summaries due at `now` (aware);
    returns how many. Does not commit."""
    found = 0
    users = await session.scalars(
        select(UserSettings)
        .join(TelegramAccount, TelegramAccount.user_id == UserSettings.user_id)
        .where(
            or_(
                UserSettings.morning_plan,
                UserSettings.evening_summary,
                UserSettings.remind_habits,
            )
        )
    )
    for prefs in users.all():
        user_id = prefs.user_id
        try:
            zone = ZoneInfo(prefs.timezone)
        except ZoneInfoNotFoundError:  # validated on save; the system may lack it
            logger.exception("digests for user %s: unknown timezone", user_id)
            continue
        local_now = now.astimezone(zone)
        today = local_now.date()
        work_days = set(prefs.work_days)
        # Yesterday too: a start after 23:00 has part of its grace past
        # midnight, on the next local day (#173).
        for day in (today, today - timedelta(days=1)) if prefs.morning_plan else ():
            start = _at(day, prefs.work_day_start, zone)
            if day.isoweekday() in work_days and start <= now < start + DIGEST_GRACE:
                found += await _digest(
                    session,
                    MORNING_PLAN,
                    user_id,
                    day,
                    now,
                    partial(bot.morning_plan_text, session, user_id, day),
                )
        # Every day, and yesterday's too, as the morning plan: a time after
        # 23:00 has part of its grace on the next local day.
        for day in (today, today - timedelta(days=1)) if prefs.remind_habits else ():
            at = _at(day, prefs.habit_reminder_time, zone)
            if at <= now < at + DIGEST_GRACE:
                found += await _digest(
                    session,
                    HABIT_REMINDER,
                    user_id,
                    day,
                    now,
                    partial(bot.habit_reminder_text, session, user_id, day, local_now),
                    partial(bot.unmarked_habits, session, user_id, day),
                    only_with_habits=True,
                    any_habits=partial(habits_service.any_unmarked, session, user_id, day),
                )
        # A midnight end is on the next local day: yesterday's summary.
        for day in (today, today - timedelta(days=1)) if prefs.evening_summary else ():
            end = _day_end(day, prefs.work_day_end, zone)
            if day.isoweekday() in work_days and end <= now < end + DIGEST_GRACE:
                found += await _digest(
                    session,
                    EVENING_SUMMARY,
                    user_id,
                    day,
                    now,
                    partial(bot.evening_summary_text, session, user_id, day, local_now),
                    partial(bot.unmarked_habits, session, user_id, day),
                )
    return found


async def schedule_reminders(session: AsyncSession) -> int:
    """Every kind of reminder due now, by the database clock; returns how
    many were stored. Does not commit. Without a configured bot, none: the
    worker could only log them, and would mark them sent."""
    if not settings.telegram_enabled:
        return 0
    now = await session.scalar(select(func.now()))
    assert now is not None
    return (
        await schedule_task_due(session)
        + await schedule_event_start(session)
        + await schedule_digests(session, now)
    )


# --- snooze (#202) -------------------------------------------------------------
# A snooze button under a reminder stores the same reminder again, due
# `minutes` later and still not sent after the deadline or the start. Its key
# names the message the button was under: a second press there finds it
# stored and changes nothing.


class SnoozeOutcome(enum.StrEnum):
    SNOOZED = "snoozed"
    GONE = "gone"  # no such task or event of this user
    CLOSED = "closed"  # the task is no longer open
    MOVED = "moved"  # the deadline or start is not the one reminded of
    MOVED_PAST = "moved_past"  # moved, and no reminder comes: past, or reminders off
    REMOVED = "removed"  # the task's deadline was removed: no reminder comes
    TOO_LATE = "too_late"  # the snooze would end at or after it


@dataclass(frozen=True)
class Snooze:
    outcome: SnoozeOutcome
    title: str | None = None
    at: datetime | None = None  # when the snoozed reminder comes (SNOOZED)
    target: datetime | None = None  # the deadline or start (MOVED_PAST: the new one)
    # at and target in the user's zone.


async def _visible_task(session: AsyncSession, task_id: int) -> Task | None:
    """The task by id, or None if it is gone or hidden from task reads (#300):
    a reminder of a hidden task is treated like one of a deleted task."""
    return await session.scalar(
        select(Task).where(Task.id == task_id, task_service.visible_tasks())
    )


async def snooze(
    session: AsyncSession,
    user_id: int,
    kind: str,
    item_id: int,
    target: datetime,
    minutes: int,
    message_id: int,
) -> Snooze:
    """Store the reminder of the task (kind "t") or event ("e") again, due
    `minutes` from now, if it is still the user's, open, at `target`, and the
    snooze ends before `target`. Does not commit."""
    item: Task | ScheduleEvent | None
    if kind == "t":
        item = await _visible_task(session, item_id)
        type_ = TASK_DUE
    else:
        item = await session.get(ScheduleEvent, item_id)
        type_ = EVENT_START
    if item is None or item.user_id != user_id:
        return Snooze(SnoozeOutcome.GONE)
    prefs = (
        await session.execute(
            select(
                UserSettings.timezone, UserSettings.remind_task_due, UserSettings.remind_event_start
            ).where(UserSettings.user_id == user_id)
        )
    ).one_or_none()
    zone = ZoneInfo((prefs.timezone if prefs else None) or "UTC")
    # The worker schedules a reminder only with a settings row that has it on.
    reminding = prefs is not None and (
        prefs.remind_task_due if kind == "t" else prefs.remind_event_start
    )
    actual = item.due_at if isinstance(item, Task) else item.start_time
    if isinstance(item, Task) and item.status not in OPEN_STATUSES:
        return Snooze(SnoozeOutcome.CLOSED, item.title)
    if actual is None:
        return Snooze(SnoozeOutcome.REMOVED, item.title)
    local_target = actual.astimezone(zone)
    now = await session.scalar(select(func.now()))
    assert now is not None
    if int(actual.timestamp()) != int(target.timestamp()):
        # A reminder comes for the new time only while it is ahead and that
        # kind of reminder is on (#277).
        if actual <= now or not reminding:
            return Snooze(SnoozeOutcome.MOVED_PAST, item.title, target=local_target)
        return Snooze(SnoozeOutcome.MOVED, item.title)
    key = f"{target_key(type_, item_id, actual)}:snooze:{message_id}"
    stored = await session.scalar(
        select(Notification.scheduled_at).where(
            Notification.user_id == user_id, Notification.dedup_key == key
        )
    )
    if stored is not None:  # pressed before under this message
        return Snooze(SnoozeOutcome.SNOOZED, item.title, stored.astimezone(zone), local_target)
    at = now + timedelta(minutes=minutes)
    if at >= actual:
        return Snooze(SnoozeOutcome.TOO_LATE, item.title, target=local_target)
    payload = (
        await _task_payload(item, zone.key, now)
        if isinstance(item, Task)
        else await _event_payload(item, zone.key, now)
    )
    row = await create_notification(
        session, user_id=user_id, type=type_, dedup_key=key, scheduled_at=at, payload=payload
    )
    return Snooze(
        SnoozeOutcome.SNOOZED, item.title, row.scheduled_at.astimezone(zone), local_target
    )


async def still_current(session: AsyncSession, notification: Notification) -> bool:
    """Whether a deadline or start reminder still says something true when it
    is sent: its task is the user's, open and due at the time reminded of, or
    its event is the user's and starts then. Other notifications, and a
    payload without the item or its time, are always current."""
    fields = {TASK_DUE: ("task_id", "due_at"), EVENT_START: ("event_id", "start_time")}
    if notification.type not in fields:
        return True
    id_field, time_field = fields[notification.type]
    try:
        item_id = int(notification.payload[id_field])
        reminded = datetime.fromisoformat(notification.payload[time_field])
    except (KeyError, TypeError, ValueError):
        return True
    item: Task | ScheduleEvent | None
    if notification.type == TASK_DUE:
        item = await _visible_task(session, item_id)
        if item is not None and item.status not in OPEN_STATUSES:
            return False
    else:
        item = await session.get(ScheduleEvent, item_id)
    if item is None or item.user_id != notification.user_id:
        return False
    actual = item.due_at if isinstance(item, Task) else item.start_time
    return actual is not None and int(actual.timestamp()) == int(reminded.timestamp())
