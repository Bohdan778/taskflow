from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_session
from app.core.dependencies import get_current_user
from app.modules.schedule import service as schedule_service
from app.modules.schedule.models import ScheduleEvent
from app.modules.schedule.schemas import (
    ScheduleEventCreate,
    ScheduleEventRead,
    ScheduleEventUpdate,
)
from app.modules.users.models import User
from app.schemas.common import PathId

router = APIRouter(prefix="/schedule", tags=["schedule"])


async def get_user_event(event_id: int, session: AsyncSession, current_user: User) -> ScheduleEvent:
    event = await schedule_service.get_user_event(session, current_user.id, event_id)
    if event is None:
        raise HTTPException(status_code=404, detail="Event not found")
    return event


@router.post("", response_model=ScheduleEventRead, status_code=201)
async def create_event(
    data: ScheduleEventCreate,
    session: AsyncSession = Depends(get_session),
    current_user: User = Depends(get_current_user),
):
    if await schedule_service.has_overlap(session, current_user.id, data.start_time, data.end_time):
        raise HTTPException(status_code=409, detail="This time overlaps with another event")

    event = ScheduleEvent(user_id=current_user.id, **data.model_dump())
    session.add(event)
    await session.commit()
    await session.refresh(event)
    return event


@router.get("", response_model=list[ScheduleEventRead])
async def get_events(
    session: AsyncSession = Depends(get_session),
    current_user: User = Depends(get_current_user),
):
    return await schedule_service.list_user_events(session, current_user.id)


@router.get("/{event_id}", response_model=ScheduleEventRead)
async def get_event(
    event_id: PathId,
    session: AsyncSession = Depends(get_session),
    current_user: User = Depends(get_current_user),
):
    return await get_user_event(event_id, session, current_user)


@router.patch("/{event_id}", response_model=ScheduleEventRead)
async def update_event(
    event_id: PathId,
    data: ScheduleEventUpdate,
    session: AsyncSession = Depends(get_session),
    current_user: User = Depends(get_current_user),
):
    event = await get_user_event(event_id, session, current_user)
    updates = data.model_dump(exclude_unset=True)

    new_start = updates.get("start_time", event.start_time)
    new_end = updates.get("end_time", event.end_time)

    if new_end <= new_start:
        raise HTTPException(status_code=422, detail="end_time must be after start_time")

    if await schedule_service.has_overlap(
        session, current_user.id, new_start, new_end, exclude_id=event.id
    ):
        raise HTTPException(status_code=409, detail="This time overlaps with another event")

    for field, value in updates.items():
        setattr(event, field, value)

    await session.commit()
    await session.refresh(event)
    return event


@router.delete("/{event_id}", status_code=204)
async def delete_event(
    event_id: PathId,
    session: AsyncSession = Depends(get_session),
    current_user: User = Depends(get_current_user),
):
    event = await get_user_event(event_id, session, current_user)
    await session.delete(event)
    await session.commit()
