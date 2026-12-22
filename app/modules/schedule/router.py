from datetime import timedelta
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Query, Response
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_session
from app.core.dependencies import get_current_user
from app.core.errors import ApiError
from app.modules.schedule import service as schedule_service
from app.modules.schedule.schemas import (
    EventListQuery,
    FreeSlot,
    FreeSlotsQuery,
    ScheduleEventCreate,
    ScheduleEventRead,
    ScheduleEventUpdate,
)
from app.modules.tasks import service as task_service
from app.modules.users import service as user_service
from app.modules.users.models import User
from app.schemas.common import PathId

router = APIRouter(prefix="/schedule", tags=["schedule"])


# Service errors and the HTTP answer for each.
_HTTP: dict[type[Exception], tuple[int, str]] = {
    schedule_service.EventNotFound: (404, "Event not found"),
    task_service.TaskNotFound: (404, "Task not found"),
    schedule_service.InvalidEventRange: (422, "end_time must be after start_time"),
    schedule_service.EventOverlap: (409, "This time overlaps with another event"),
    # The message is the error's own: it names the cap from the settings.
    schedule_service.TooManyEvents: (409, ""),
}
_ERRORS = tuple(_HTTP)


def _http_error(e: Exception) -> HTTPException:
    status, message = _HTTP[type(e)]
    if isinstance(e, schedule_service.EventOverlap):
        # details: the events in the way, as GET /schedule returns them.
        details = [ScheduleEventRead.model_validate(c).model_dump(mode="json") for c in e.conflicts]
        return ApiError(status, message, details)
    if isinstance(e, schedule_service.TooManyEvents):
        return ApiError(status, str(e), code="events_limit")
    return HTTPException(status_code=status, detail=message)


@router.post("", response_model=ScheduleEventRead, status_code=201)
async def create_event(
    data: ScheduleEventCreate,
    session: AsyncSession = Depends(get_session),
    current_user: User = Depends(get_current_user),
):
    try:
        event = await schedule_service.create_event(session, current_user.id, **data.model_dump())
    except _ERRORS as e:
        raise _http_error(e) from e
    await session.commit()
    return event


@router.get(
    "",
    response_model=list[ScheduleEventRead],
    responses={
        200: {
            "headers": {
                "X-Total-Count": {
                    "description": "Events matching start / end, ignoring limit/offset",
                    "schema": {"type": "integer"},
                }
            }
        }
    },
)
async def get_events(
    params: Annotated[EventListQuery, Query()],
    response: Response,
    session: AsyncSession = Depends(get_session),
    current_user: User = Depends(get_current_user),
):
    """The user's events by start time; start / end keep only those that
    intersect [start, end). One page: at most `limit` (500 without it); the
    number of events matching start / end is in X-Total-Count."""
    events = await schedule_service.list_user_events(
        session,
        current_user.id,
        params.start,
        params.end,
        limit=params.limit,
        offset=params.offset,
    )
    if params.offset == 0 and len(events) < params.limit:
        total = len(events)
    else:
        total = await schedule_service.count_user_events(
            session, current_user.id, params.start, params.end
        )
    response.headers["X-Total-Count"] = str(total)
    return events


# Before /{event_id}: that route would take "free-slots" as an id (422).
@router.get("/free-slots", response_model=list[FreeSlot])
async def get_free_slots(
    params: Annotated[FreeSlotsQuery, Query()],
    session: AsyncSession = Depends(get_session),
    current_user: User = Depends(get_current_user),
):
    """Free time in [start, end) (at most 31 days) inside the user's working
    hours and days (GET /users/me/settings), read in the user's timezone,
    without the user's events, each at least min_duration minutes long.
    Ordered, in UTC."""
    try:
        slots = await schedule_service.find_free_slots(
            session,
            current_user.id,
            params.start,
            params.end,
            timedelta(minutes=params.min_duration),
            params.work_start,
            params.work_end,
        )
    except user_service.InvalidWorkHours as e:
        raise HTTPException(status_code=422, detail=str(e)) from e
    await session.commit()  # get_settings may have created the settings row
    return [FreeSlot(start_time=s, end_time=e) for s, e in slots]


@router.get("/{event_id}", response_model=ScheduleEventRead)
async def get_event(
    event_id: PathId,
    session: AsyncSession = Depends(get_session),
    current_user: User = Depends(get_current_user),
):
    event = await schedule_service.get_user_event(session, current_user.id, event_id)
    if event is None:
        raise HTTPException(status_code=404, detail="Event not found")
    return event


@router.patch("/{event_id}", response_model=ScheduleEventRead)
async def update_event(
    event_id: PathId,
    data: ScheduleEventUpdate,
    session: AsyncSession = Depends(get_session),
    current_user: User = Depends(get_current_user),
):
    try:
        event = await schedule_service.update_event(
            session, current_user.id, event_id, data.model_dump(exclude_unset=True)
        )
    except _ERRORS as e:
        raise _http_error(e) from e
    await session.commit()
    return event


@router.delete("/{event_id}", status_code=204)
async def delete_event(
    event_id: PathId,
    session: AsyncSession = Depends(get_session),
    current_user: User = Depends(get_current_user),
):
    try:
        await schedule_service.delete_event(session, current_user.id, event_id)
    except schedule_service.EventNotFound as e:
        raise _http_error(e) from e
    await session.commit()
