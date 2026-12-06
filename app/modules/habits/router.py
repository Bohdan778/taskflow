from datetime import date

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_session
from app.core.dependencies import get_current_user
from app.modules.habits import service as habit_service
from app.modules.habits.schemas import (
    HabitCreate,
    HabitLogRead,
    HabitRead,
    HabitStats,
    HabitWithLogs,
)
from app.modules.habits.streaks import calculate_streaks
from app.modules.users import service as user_service
from app.modules.users.models import User
from app.schemas.common import PathId

router = APIRouter(prefix="/habits", tags=["habits"])


# Service errors and the HTTP answer for each.
_HTTP: dict[type[Exception], tuple[int, str]] = {
    habit_service.HabitNotFound: (404, "Habit not found"),
    habit_service.FutureDate: (400, "Cannot log a future date"),
    habit_service.AlreadyLogged: (409, "Already logged for this date"),
    habit_service.MarkNotFound: (404, "Mark not found"),
}
_ERRORS = tuple(_HTTP)


def _http_error(e: Exception) -> HTTPException:
    status, message = _HTTP[type(e)]
    return HTTPException(status_code=status, detail=message)


@router.post("", response_model=HabitRead, status_code=201)
async def create_habit(
    data: HabitCreate,
    session: AsyncSession = Depends(get_session),
    current_user: User = Depends(get_current_user),
):
    habit = await habit_service.create_habit(session, current_user.id, data.name, data.description)
    await session.commit()
    return habit


@router.get("", response_model=list[HabitWithLogs])
async def get_habits(
    session: AsyncSession = Depends(get_session),
    current_user: User = Depends(get_current_user),
):
    return await habit_service.list_user_habits(session, current_user.id)


@router.post("/{habit_id}/logs", response_model=HabitLogRead, status_code=201)
async def log_habit(
    habit_id: PathId,
    log_date: date | None = None,
    session: AsyncSession = Depends(get_session),
    current_user: User = Depends(get_current_user),
):
    today = await user_service.today(session, current_user.id)
    try:
        log = await habit_service.log_habit(
            session, current_user.id, habit_id, log_date or today, today
        )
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
    day = log_date or await user_service.today(session, current_user.id)
    try:
        await habit_service.unlog_habit(session, current_user.id, habit_id, day)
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
        habit = await habit_service.get_user_habit(session, current_user.id, habit_id)
    except _ERRORS as e:
        raise _http_error(e) from e
    log_dates = await habit_service.log_dates(session, habit.id)

    today = await user_service.today(session, current_user.id)
    current, longest = calculate_streaks(log_dates, today)
    return HabitStats(
        habit_id=habit.id,
        total_logs=len(log_dates),
        current_streak=current,
        longest_streak=longest,
        done_today=today in log_dates,
    )
