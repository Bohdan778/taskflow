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


async def _ensure_own_task(session: AsyncSession, user_id: int, task_id: int) -> None:
    """Raises task_service.TaskNotFound unless the task is the user's."""
    await task_service.get_task(session, user_id, task_id)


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
    Does not commit."""
    await _check_slot(session, user_id, fields["start_time"], fields["end_time"])
    if fields.get("task_id") is not None:
        await _ensure_own_task(session, user_id, fields["task_id"])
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
    change and is not checked again. Does not commit."""
    event = await get_user_event(session, user_id, event_id)
    if event is None:
        raise EventNotFound(event_id)
    await _check_slot(
        session,
        user_id,
        fields.get("start_time", event.start_time),
        fields.get("end_time", event.end_time),
        exclude_id=event.id,
    )
    new_task = fields.get("task_id")
    if new_task is not None and new_task != event.task_id:
        await _ensure_own_task(session, user_id, new_task)
    for name, value in fields.items():
        setattr(event, name, value)
    await session.flush()
    return event


async def delete_event(session: AsyncSession, user_id: int, event_id: int) -> None:
    """Raises EventNotFound. Does not commit."""
    event = await get_user_event(session, user_id, event_id)
    if event is None:
        raise EventNotFound(event_id)
    await session.delete(event)
