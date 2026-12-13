from datetime import date, timedelta
from typing import Annotated

from annotated_types import Interval
from fastapi import APIRouter, Depends, Query
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_session
from app.core.dependencies import get_current_user
from app.core.errors import ApiError
from app.modules.habits import service as habit_service
from app.modules.habits.history import HISTORY_MAX_DAYS, default_period
from app.modules.habits.schedule import FIRST_DAY, LAST_DAY
from app.modules.habits.schemas import (
    HabitCreate,
    HabitHistoryPage,
    HabitLogRead,
    HabitOrder,
    HabitRead,
    HabitStats,
    HabitUpdate,
    HabitWithLogs,
)
from app.modules.users import service as user_service
from app.modules.users.models import User
from app.schemas.common import PathId

# A day GET /habits can be asked about.
AskedDay = Annotated[date, Interval(ge=FIRST_DAY, le=LAST_DAY)]

router = APIRouter(prefix="/habits", tags=["habits"])


# Service errors and the HTTP answer for each: status, message, and a code of
# its own where the status's code is not enough. The two 404s of
# DELETE /habits/{id}/logs need one: the frontend counts an unmarked day as
# already done and a deleted habit as a failure (alreadySo in
# frontend/src/features/habits/api.ts).
_HTTP: dict[type[Exception], tuple[int, str, str | None]] = {
    habit_service.HabitNotFound: (404, "Habit not found", "habit_not_found"),
    habit_service.FutureDate: (400, "Cannot log a future date", None),
    habit_service.TooEarly: (400, "Cannot log a date before 2000", None),
    habit_service.AlreadyLogged: (409, "Already logged for this date", None),
    habit_service.MarkNotFound: (404, "Mark not found", "mark_not_found"),
    habit_service.StaleOrder: (
        409,
        "The order must list each of your habits that is not archived: reload them",
        "habit_order_stale",
    ),
}
_ERRORS = tuple(_HTTP)


def _http_error(e: Exception) -> ApiError:
    status, message, code = _HTTP[type(e)]
    return ApiError(status, message, code=code)


@router.post("", response_model=HabitRead, status_code=201)
async def create_habit(
    data: HabitCreate,
    session: AsyncSession = Depends(get_session),
    current_user: User = Depends(get_current_user),
):
    habit = await habit_service.create_habit(session, current_user.id, data)
    await session.commit()
    return habit


# Declared before the /{habit_id} routes, so "order" is not taken for an id.
@router.put("/order", status_code=204)
async def order_habits(
    data: HabitOrder,
    session: AsyncSession = Depends(get_session),
    current_user: User = Depends(get_current_user),
):
    """Put the habits in the list in the order of `ids`: each habit that is
    not archived, once. 409 `habit_order_stale` if the list has changed
    (reload it); archived habits keep their place after the others."""
    try:
        await habit_service.order_habits(session, current_user.id, data.ids)
    except _ERRORS as e:
        raise _http_error(e) from e
    await session.commit()


@router.patch("/{habit_id}", response_model=HabitRead)
async def update_habit(
    data: HabitUpdate,
    habit_id: PathId,
    session: AsyncSession = Depends(get_session),
    current_user: User = Depends(get_current_user),
):
    try:
        habit = await habit_service.update_habit(
            session, current_user.id, habit_id, data.model_dump(exclude_unset=True)
        )
    except _ERRORS as e:
        raise _http_error(e) from e
    await session.commit()
    return habit


@router.get("", response_model=list[HabitWithLogs])
async def get_habits(
    day: Annotated[
        AskedDay | None,
        Query(
            alias="date",
            description="The day each habit's `day` is for; the user's today if not given.",
        ),
    ] = None,
    archived: Annotated[
        bool,
        Query(description="The habits in the archive instead of those in the list."),
    ] = False,
    session: AsyncSession = Depends(get_session),
    current_user: User = Depends(get_current_user),
):
    return await habit_service.habits_for_day(session, current_user.id, day, archived=archived)


@router.get("/history", response_model=HabitHistoryPage)
async def get_history(
    start: Annotated[
        AskedDay | None,
        Query(alias="from", description="First day; by default the Monday 20 weeks back."),
    ] = None,
    end: Annotated[
        AskedDay | None, Query(alias="to", description="Last day; the user's today by default.")
    ] = None,
    session: AsyncSession = Depends(get_session),
    current_user: User = Depends(get_current_user),
):
    """Each habit in the list with its marks over the period (at most 53
    weeks) and its last 30 days kept: the History tab (#263)."""
    today = await user_service.today(session, current_user.id)
    default_start, default_end = default_period(today)
    start, end = start or default_start, end or default_end
    if not start <= end <= start + timedelta(days=HISTORY_MAX_DAYS - 1):
        raise ApiError(
            422,
            "The period must end on or after its start, at most 53 weeks later",
            code="history_period",
        )
    return await habit_service.habit_history(session, current_user.id, start, end)


@router.post("/{habit_id}/logs", response_model=HabitLogRead, status_code=201)
async def log_habit(
    habit_id: PathId,
    log_date: date | None = None,
    session: AsyncSession = Depends(get_session),
    current_user: User = Depends(get_current_user),
):
    try:
        log = await habit_service.log_habit(session, current_user.id, habit_id, log_date)
    except _ERRORS as e:
        raise _http_error(e) from e
    await session.commit()
    return log


@router.delete("/{habit_id}/logs", status_code=204)
async def unlog_habit(
    habit_id: PathId,
    log_date: date | None = None,
    session: AsyncSession = Depends(get_session),
    current_user: User = Depends(get_current_user),
):
    """Cancel the mark for log_date, by default the user's today."""
    try:
        await habit_service.unlog_habit(session, current_user.id, habit_id, log_date)
    except _ERRORS as e:
        raise _http_error(e) from e
    await session.commit()


@router.delete("/{habit_id}", status_code=204)
async def delete_habit(
    habit_id: PathId,
    session: AsyncSession = Depends(get_session),
    current_user: User = Depends(get_current_user),
):
    try:
        await habit_service.delete_habit(session, current_user.id, habit_id)
    except _ERRORS as e:
        raise _http_error(e) from e
    await session.commit()


@router.get("/{habit_id}/stats", response_model=HabitStats)
async def get_habit_stats(
    habit_id: PathId,
    session: AsyncSession = Depends(get_session),
    current_user: User = Depends(get_current_user),
):
    try:
        return await habit_service.habit_stats(session, current_user.id, habit_id)
    except _ERRORS as e:
        raise _http_error(e) from e
