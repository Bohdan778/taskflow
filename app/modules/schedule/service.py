"""Schedule business logic. Every lookup is scoped to the owning user."""

from datetime import datetime

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.modules.schedule.models import ScheduleEvent
from app.modules.tasks import service as task_service


class EventNotFound(LookupError):
    """The event does not exist or belongs to another user."""


class InvalidEventRange(ValueError):
    """end_time is not after start_time."""


class EventOverlap(ValueError):
    """The event would intersect another event of the same user."""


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


async def list_user_events(session: AsyncSession, user_id: int) -> list[ScheduleEvent]:
    result = await session.scalars(
        select(ScheduleEvent)
        .where(ScheduleEvent.user_id == user_id)
        .order_by(ScheduleEvent.start_time)
    )
    return list(result)


async def has_overlap(
    session: AsyncSession,
    user_id: int,
    start_time: datetime,
    end_time: datetime,
    exclude_id: int | None = None,
) -> bool:
    """Whether another event of the user intersects [start_time, end_time).
    Events that only touch (one ends when the other starts) do not."""
    query = select(ScheduleEvent.id).where(
        ScheduleEvent.user_id == user_id,
        ScheduleEvent.end_time > start_time,
        ScheduleEvent.start_time < end_time,
    )
    if exclude_id is not None:
        query = query.where(ScheduleEvent.id != exclude_id)
    return await session.scalar(query.limit(1)) is not None


async def _check_slot(
    session: AsyncSession,
    user_id: int,
    start_time: datetime,
    end_time: datetime,
    exclude_id: int | None = None,
) -> None:
    if end_time <= start_time:
        raise InvalidEventRange("end_time must be after start_time")
    if await has_overlap(session, user_id, start_time, end_time, exclude_id):
        raise EventOverlap


async def create_event(session: AsyncSession, user_id: int, **fields) -> ScheduleEvent:
    """Add an event. Raises InvalidEventRange, EventOverlap, or
    task_service.TaskNotFound for a task_id that is not the user's task.
    Does not commit; the event is flushed, so the caller can answer with it
    without reading it back after the commit (#81). The task is checked
    before the time: a missing task is reported even if the slot is taken."""
    if fields.get("task_id") is not None:
        await task_service.ensure_linkable(session, user_id, fields["task_id"])
    await _check_slot(session, user_id, fields["start_time"], fields["end_time"])
    event = ScheduleEvent(user_id=user_id, **fields)
    session.add(event)
    await session.flush()
    return event


async def update_event(
    session: AsyncSession, user_id: int, event_id: int, fields: dict
) -> ScheduleEvent:
    """PATCH /schedule/{id}: apply the fields present, then check the merged
    times. Raises EventNotFound, InvalidEventRange, EventOverlap,
    task_service.TaskNotFound. Re-sending the current task_id is not a
    change and is not checked again. Does not commit; returns the event as it
    will be saved. The event's row is locked first (see _locked_event), the
    task is checked before the time, as in create_event."""
    event = await _locked_event(session, user_id, event_id)
    new_task = fields.get("task_id")
    # Only a new link is checked: deleting the task this event already links
    # to would wait for the event's row lock held here (see ensure_linkable).
    if new_task is not None and new_task != event.task_id:
        await task_service.ensure_linkable(session, user_id, new_task)
    await _check_slot(
        session,
        user_id,
        fields.get("start_time", event.start_time),
        fields.get("end_time", event.end_time),
        exclude_id=event.id,
    )
    for name, value in fields.items():
        setattr(event, name, value)
    await session.flush()
    return event


async def delete_event(session: AsyncSession, user_id: int, event_id: int) -> None:
    """Raises EventNotFound, also when a concurrent DELETE removes the event
    first: the row is locked before it is read (see _locked_event). Does not
    commit."""
    event = await _locked_event(session, user_id, event_id)
    await session.delete(event)
