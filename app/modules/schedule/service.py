"""Schedule business logic. Every lookup is scoped to the owning user."""

from datetime import datetime

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.modules.schedule.models import ScheduleEvent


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
