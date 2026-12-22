"""Schedule business logic. Every lookup is scoped to the owning user.

Two events of one user never overlap: the database refuses it (exclusion
constraint ex_schedule_events_no_overlap, #23). Every write that sets an
event's time takes the user's schedule lock first (lock_user_schedule), so
its own check sees every committed event and reports what is in the way.

Every write also queues the event for the user's Google Calendar, in the
same transaction (app/modules/integrations/sync.py, #39): the write never
waits for Google, and a job is saved exactly when the change is."""

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from datetime import datetime, time, timedelta
from zoneinfo import ZoneInfo

from sqlalchemy import Select, func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.core.database import EXCLUSION_VIOLATION, violates
from app.modules.integrations import sync as calendar_sync
from app.modules.schedule.free_slots import Interval, free_intervals, working_windows
from app.modules.schedule.models import NO_OVERLAP, ScheduleEvent
from app.modules.tasks import service as task_service
from app.modules.users import service as user_service

# Advisory lock class id of a user's schedule: pg_advisory_xact_lock(SCHEDULE_LOCK, user_id).
SCHEDULE_LOCK = 23
# At most this many conflicting events are reported in an EventOverlap.
CONFLICTS_SHOWN = 10
# What the Google Calendar copy of an event shows: a change of anything else
# (the linked task) is not sent there.
_SYNCED_FIELDS = frozenset({"title", "description", "start_time", "end_time"})


class EventNotFound(LookupError):
    """The event does not exist or belongs to another user."""


class TooManyEvents(ValueError):
    """The user already has settings.EVENTS_MAX_PER_USER events (#329)."""


class InvalidEventRange(ValueError):
    """end_time is not after start_time."""


class EventOverlap(ValueError):
    """The event would intersect other events of the same user: conflicts
    holds the earliest of them (at most CONFLICTS_SHOWN), by start_time."""

    def __init__(self, conflicts: list[ScheduleEvent]):
        super().__init__([e.id for e in conflicts])
        self.conflicts = conflicts


async def lock_user_schedule(session: AsyncSession, user_id: int) -> None:
    """Serialize writes of the user's event times until the transaction ends.

    The exclusion constraint alone keeps overlaps out, but two writes into
    the same free slot would both pass the check below, and Postgres checks
    an exclusion constraint after adding the new row to its index: each
    write can then wait for the other's uncommitted row, a deadlock that
    Postgres breaks by failing one of them (40P01, a 500). Under this lock
    such writes run one after the other, and the check sees every committed
    event, so the 409 names what is in the way.

    Take it first, before any row lock. An advisory lock, not a row lock on
    users: it does not wait for Kanban moves (lock_board) or block them.
    Writers outside this module that set event times (calendar sync) must
    take it too. One that does not still cannot create an overlap: the
    constraint refuses it, and _written_in_savepoint answers EventOverlap
    when this request loses; but the deadlock above stays possible against
    it, in a narrow window."""
    await session.execute(select(func.pg_advisory_xact_lock(SCHEDULE_LOCK, user_id)))


async def get_user_event(
    session: AsyncSession, user_id: int, event_id: int
) -> ScheduleEvent | None:
    """The event, or None if it does not exist or belongs to someone else."""
    return await session.scalar(
        select(ScheduleEvent).where(ScheduleEvent.id == event_id, ScheduleEvent.user_id == user_id)
    )


async def _locked_event(session: AsyncSession, user_id: int, event_id: int) -> ScheduleEvent:
    """The user's event, its row locked FOR NO KEY UPDATE until the
    transaction ends (the lock an UPDATE takes anyway, taken before reading):
    a DELETE in progress finishes first and the event is not found, or waits
    until this change commits (#81). Raises EventNotFound."""
    event = await session.scalar(
        select(ScheduleEvent)
        .where(ScheduleEvent.id == event_id, ScheduleEvent.user_id == user_id)
        .with_for_update(key_share=True)
    )
    if event is None:
        raise EventNotFound(event_id)
    return event


def _events_query(
    user_id: int,
    start: datetime | None,
    end: datetime | None,
    starts_from: datetime | None,
) -> Select:
    query = select(ScheduleEvent).where(ScheduleEvent.user_id == user_id)
    if start is not None:
        query = query.where(ScheduleEvent.end_time > start)
    if end is not None:
        query = query.where(ScheduleEvent.start_time < end)
    if starts_from is not None:
        query = query.where(ScheduleEvent.start_time >= starts_from)
    return query


async def list_user_events(
    session: AsyncSession,
    user_id: int,
    start: datetime | None = None,
    end: datetime | None = None,
    *,
    starts_from: datetime | None = None,
    limit: int | None = None,
) -> list[ScheduleEvent]:
    """The user's events by start_time; with start / end, only those that
    intersect [start, end) (half-open, like the events themselves). With
    starts_from, only those that start then or later: one already running at
    that moment is left out. At most limit of them, the earliest."""
    query = _events_query(user_id, start, end, starts_from).order_by(
        ScheduleEvent.start_time, ScheduleEvent.id
    )
    if limit is not None:
        query = query.limit(limit)
    return list(await session.scalars(query))


async def list_user_events_page(
    session: AsyncSession,
    user_id: int,
    start: datetime | None,
    end: datetime | None,
    *,
    limit: int,
    offset: int,
) -> tuple[list[ScheduleEvent], int]:
    """One page of list_user_events plus how many events match start / end,
    counted by a window function in the same query, so both come from one
    snapshot (as list_user_tasks). Only a page past the end has no row to
    carry it; then a separate COUNT is run."""
    query = _events_query(user_id, start, end, None)
    rows = (
        await session.execute(
            query.add_columns(func.count().over())
            .order_by(ScheduleEvent.start_time, ScheduleEvent.id)
            .limit(limit)
            .offset(offset)
        )
    ).all()
    if rows:
        return [event for event, _ in rows], rows[0][1]
    if offset == 0:
        return [], 0
    return [], await count_user_events(session, user_id, start, end)


async def count_user_events(
    session: AsyncSession,
    user_id: int,
    start: datetime | None = None,
    end: datetime | None = None,
    *,
    starts_from: datetime | None = None,
) -> int:
    """How many events list_user_events would give without a limit."""
    query = _events_query(user_id, start, end, starts_from)
    count = await session.scalar(select(func.count()).select_from(query.subquery()))
    return count or 0


async def conflicting_events(
    session: AsyncSession,
    user_id: int,
    start_time: datetime,
    end_time: datetime,
    exclude_id: int | None = None,
) -> list[ScheduleEvent]:
    """The user's events that intersect [start_time, end_time), earliest
    first, at most CONFLICTS_SHOWN. Events that only touch (one ends when the
    other starts) do not intersect."""
    query = select(ScheduleEvent).where(
        ScheduleEvent.user_id == user_id,
        ScheduleEvent.end_time > start_time,
        ScheduleEvent.start_time < end_time,
    )
    if exclude_id is not None:
        query = query.where(ScheduleEvent.id != exclude_id)
    with session.no_autoflush:  # the event being written must not be flushed by this read
        result = await session.scalars(
            query.order_by(ScheduleEvent.start_time, ScheduleEvent.id).limit(CONFLICTS_SHOWN)
        )
        return list(result)


async def _check_slot(
    session: AsyncSession,
    user_id: int,
    start_time: datetime,
    end_time: datetime,
    exclude_id: int | None = None,
) -> None:
    if end_time <= start_time:
        raise InvalidEventRange("end_time must be after start_time")
    conflicts = await conflicting_events(session, user_id, start_time, end_time, exclude_id)
    if conflicts:
        raise EventOverlap(conflicts)


@asynccontextmanager
async def _written_in_savepoint(
    session: AsyncSession,
    user_id: int,
    start_time: datetime,
    end_time: datetime,
    exclude_id: int | None = None,
) -> AsyncIterator[None]:
    """Make the change in the body, then flush it, all inside a savepoint.
    If the exclusion constraint still refuses it (an overlapping event of a
    writer that skipped the schedule lock, committed meanwhile), raise
    EventOverlap with that event, which this transaction can now see,
    instead of a database error.

    The change must be made inside the body, not before: begin_nested()
    first flushes what is pending, and a failure there is outside the
    savepoint and aborts the whole transaction. The slot is passed in: after
    the savepoint is rolled back the event's attributes are expired and
    cannot be read in an async session."""
    try:
        async with session.begin_nested():
            yield
            await session.flush()
    except IntegrityError as e:
        if not violates(e, EXCLUSION_VIOLATION, NO_OVERLAP):
            raise
        conflicts = await conflicting_events(session, user_id, start_time, end_time, exclude_id)
        raise EventOverlap(conflicts) from e


async def create_event(session: AsyncSession, user_id: int, **fields) -> ScheduleEvent:
    """Add an event. Raises TooManyEvents, InvalidEventRange, EventOverlap,
    or task_service.TaskNotFound for a task_id that is not the user's task.
    Does not commit; the event is flushed, so the caller can answer with it
    without reading it back after the commit (#81). The task is checked
    before the time: a missing task is reported even if the slot is taken.
    The count is checked under the schedule lock, so two creates at once
    cannot both pass it."""
    await lock_user_schedule(session, user_id)
    cap = settings.EVENTS_MAX_PER_USER
    count = await session.scalar(
        select(func.count()).select_from(ScheduleEvent).where(ScheduleEvent.user_id == user_id)
    )
    if (count or 0) >= cap:
        raise TooManyEvents(
            f"You can have at most {cap} events in your schedule: delete some to add more"
        )
    if fields.get("task_id") is not None:
        await task_service.ensure_linkable(session, user_id, fields["task_id"])
    await _check_slot(session, user_id, fields["start_time"], fields["end_time"])
    event = ScheduleEvent(user_id=user_id, **fields)
    async with _written_in_savepoint(session, user_id, fields["start_time"], fields["end_time"]):
        session.add(event)
    await calendar_sync.mark_changed(session, user_id, event.id)
    return event


async def update_event(
    session: AsyncSession, user_id: int, event_id: int, fields: dict
) -> ScheduleEvent:
    """PATCH /schedule/{id}: apply the fields present, then check the merged
    times. Raises EventNotFound, InvalidEventRange, EventOverlap,
    task_service.TaskNotFound. Re-sending the current task_id is not a
    change and is not checked again. Does not commit; returns the event as it
    will be saved. Locks: the user's schedule, then the event's row (see
    _locked_event), then the task; the task is checked before the time, as
    in create_event."""
    await lock_user_schedule(session, user_id)
    event = await _locked_event(session, user_id, event_id)
    new_task = fields.get("task_id")
    # Only a new link is checked: deleting the task this event already links
    # to would wait for the event's row lock held here (see ensure_linkable).
    if new_task is not None and new_task != event.task_id:
        await task_service.ensure_linkable(session, user_id, new_task)
    start_time = fields.get("start_time", event.start_time)
    end_time = fields.get("end_time", event.end_time)
    await _check_slot(session, user_id, start_time, end_time, exclude_id=event.id)
    async with _written_in_savepoint(session, user_id, start_time, end_time, exclude_id=event_id):
        for name, value in fields.items():
            setattr(event, name, value)
    if _SYNCED_FIELDS & fields.keys():
        await calendar_sync.mark_changed(session, user_id, event_id)
    return event


async def find_free_slots(
    session: AsyncSession,
    user_id: int,
    start: datetime,
    end: datetime,
    min_duration: timedelta,
    work_start: time | None = None,
    work_end: time | None = None,
) -> list[Interval]:
    """Free time of the user in [start, end): their working hours (from
    settings, or work_start / work_end for this call) on their working days,
    as local times in their timezone, minus their events, keeping intervals
    of at least min_duration. An end at 00:00 is the end of the day (#89).
    Raises user_service.InvalidWorkHours if the hours would not end after
    they start. Ordered, in UTC.

    Reads the settings with user_service.get_settings, which creates a
    missing row: the caller commits."""
    settings = await user_service.get_settings(session, user_id)
    day_start = settings.work_day_start if work_start is None else work_start
    day_end = settings.work_day_end if work_end is None else work_end
    if not user_service.ends_after_start(day_start, day_end):
        raise user_service.InvalidWorkHours(
            "work_end must be after work_start, or 00:00 for the end of the day"
        )
    windows = working_windows(
        start, end, ZoneInfo(settings.timezone), day_start, day_end, settings.work_days
    )
    if not windows:
        return []
    rows = await session.execute(
        select(ScheduleEvent.start_time, ScheduleEvent.end_time)
        .where(
            ScheduleEvent.user_id == user_id,
            ScheduleEvent.end_time > windows[0][0],
            ScheduleEvent.start_time < windows[-1][1],
        )
        .order_by(ScheduleEvent.start_time)
    )
    busy = [(row.start_time, row.end_time) for row in rows]
    return free_intervals(windows, busy, min_duration)


async def delete_event(session: AsyncSession, user_id: int, event_id: int) -> None:
    """Raises EventNotFound, also when a concurrent DELETE removes the event
    first: the row is locked before it is read (see _locked_event). Does not
    commit. Needs no schedule lock: removing an event cannot create an
    overlap. Its Google id is read under the row lock, which a sync giving
    the event an id holds too: a delete never misses one."""
    event = await _locked_event(session, user_id, event_id)
    external_event_id = event.external_event_id
    await session.delete(event)
    await calendar_sync.mark_changed(session, user_id, event_id, external_event_id)
