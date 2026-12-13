"""Habits business logic. Every lookup is scoped to the owning user.

Writes do not commit: the router does. What a write answers with is flushed
and loaded before the commit, so a DELETE committed right after it cannot
turn the answer into a 500 (#81)."""

from dataclasses import dataclass
from datetime import date

from sqlalchemy import delete, func, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.modules.habits.models import Habit, HabitLog
from app.modules.habits.schedule import FIRST_DAY, HabitSchedule, StreakUnit, day_progress
from app.modules.habits.schemas import (
    HabitCreate,
    HabitDay,
    HabitLogRead,
    HabitRead,
    HabitStats,
    HabitWithLogs,
)
from app.modules.habits.streaks import calculate_streaks
from app.modules.users import service as user_service
from app.modules.users.models import User

_UNIQUE_VIOLATION = "23505"  # SQLSTATE


class HabitNotFound(LookupError):
    """The habit does not exist or belongs to another user."""


class FutureDate(ValueError):
    """A mark for a day after the user's today."""


class TooEarly(ValueError):
    """A mark for a day before FIRST_DAY."""


class AlreadyLogged(ValueError):
    """The habit is already marked for that day."""


class MarkNotFound(LookupError):
    """The habit is not marked for that day."""


class StaleOrder(ValueError):
    """A new order that does not list exactly the user's habits in the list."""


async def get_user_habit(session: AsyncSession, user_id: int, habit_id: int) -> Habit:
    """The user's habit. Raises HabitNotFound."""
    habit = await session.scalar(
        select(Habit).where(Habit.id == habit_id, Habit.user_id == user_id)
    )
    if habit is None:
        raise HabitNotFound(habit_id)
    return habit


async def _locked_habit(
    session: AsyncSession, user_id: int, habit_id: int, *, for_delete: bool
) -> Habit:
    """The user's habit, its row locked until the transaction ends: FOR
    UPDATE to delete it, FOR KEY SHARE to add or remove its marks (the lock
    their foreign key check takes anyway, taken before reading). FOR KEY
    SHARE conflicts with a DELETE but not with FOR NO KEY UPDATE, so marks
    would not block a plain UPDATE of the habit (a rename). A DELETE in
    progress finishes first and the habit is not found (#81). Raises
    HabitNotFound."""
    query = select(Habit).where(Habit.id == habit_id, Habit.user_id == user_id)
    query = (
        query.with_for_update() if for_delete else query.with_for_update(read=True, key_share=True)
    )
    habit = await session.scalar(query)
    if habit is None:
        raise HabitNotFound(habit_id)
    return habit


async def _list_user_habits(
    session: AsyncSession, user_id: int, archived: bool | None = None
) -> list[Habit]:
    """The user's habits with their marks, in the user's order: those in the
    list (archived False), in the archive (True) or all (None)."""
    query = select(Habit).where(Habit.user_id == user_id)
    if archived is not None:
        query = query.where(
            Habit.archived_at.is_not(None) if archived else Habit.archived_at.is_(None)
        )
    result = await session.scalars(
        query.options(selectinload(Habit.logs)).order_by(Habit.sort_order, Habit.id)
    )
    return list(result)


@dataclass(frozen=True)
class HabitStreaks:
    """A habit, its marks loaded, with its current and longest streak, in
    days or weeks (unit)."""

    habit: Habit
    current: int
    longest: int
    unit: StreakUnit


async def habit_streaks(
    session: AsyncSession, user_id: int, today: date, archived: bool | None = None
) -> list[HabitStreaks]:
    """Each of the user's habits (in the list, in the archive or all, as in
    _list_user_habits), its marks loaded, with its streaks up to `today`, in
    the user's order. The one place that turns a user's habits into streaks
    (#181); habit_stats counts a single habit with the same
    calculate_streaks. The caller gives `today`, so an answer that reads the
    clock once counts every figure from the same day."""
    streaks = []
    for habit in await _list_user_habits(session, user_id, archived):
        schedule = HabitSchedule.of(habit)
        current, longest = calculate_streaks([log.log_date for log in habit.logs], today, schedule)
        streaks.append(
            HabitStreaks(habit=habit, current=current, longest=longest, unit=schedule.streak_unit)
        )
    return streaks


async def habits_for_day(
    session: AsyncSession, user_id: int, day: date | None = None, *, archived: bool = False
) -> list[HabitWithLogs]:
    """The user's habits in the list (or in the archive), in the user's
    order, with their marks, their streaks up to the user's today and how
    each stands on `day` (the user's today if not given): what the Today tab
    shows, and the bot's list (#201, #263)."""
    today = await user_service.today(session, user_id)
    day = day or today
    habits = []
    for s in await habit_streaks(session, user_id, today, archived):
        dates = {log.log_date for log in s.habit.logs}
        progress = day_progress(HabitSchedule.of(s.habit), dates, day)
        habits.append(
            HabitWithLogs(
                **HabitRead.model_validate(s.habit).model_dump(),
                logs=[HabitLogRead.model_validate(log) for log in s.habit.logs],
                day=HabitDay(
                    date=progress.day,
                    scheduled=progress.scheduled,
                    done=progress.done,
                    week_done=progress.week_done,
                    week_target=progress.week_target,
                ),
                current_streak=s.current,
                longest_streak=s.longest,
                streak_unit=s.unit,
            )
        )
    return habits


async def _lock_habit_list(session: AsyncSession, user_id: int) -> None:
    """Serialize changes of the order of the user's habits until the
    transaction ends: a create reads max(sort_order) after it, so two
    habits created at once do not take the same place. The users row FOR
    NO KEY UPDATE, as tasks' lock_board: it does not hold up the inserts of
    the user's child rows (FOR KEY SHARE)."""
    await session.execute(select(User.id).where(User.id == user_id).with_for_update(key_share=True))


async def create_habit(session: AsyncSession, user_id: int, data: HabitCreate) -> Habit:
    """A new habit, last in the user's list."""
    await _lock_habit_list(session, user_id)
    habit = Habit(
        user_id=user_id, sort_order=await _last_place(session, user_id), **data.model_dump()
    )
    session.add(habit)
    await session.flush()
    await session.refresh(habit)  # created_at comes from the database
    return habit


async def _last_place(session: AsyncSession, user_id: int) -> int:
    """The place after every habit of the user. Under _lock_habit_list."""
    last = await session.scalar(select(func.max(Habit.sort_order)).where(Habit.user_id == user_id))
    return (last or 0) + 1


async def update_habit(session: AsyncSession, user_id: int, habit_id: int, fields: dict) -> Habit:
    """PATCH /habits/{id}: set the fields given (validated by HabitUpdate).
    `archived` sets archived_at (kept when the habit already is archived) or
    clears it and puts the habit last, under _lock_habit_list.
    Raises HabitNotFound. The row is locked FOR NO KEY UPDATE, the lock its
    UPDATE takes anyway: a DELETE in progress finishes first and the habit
    is not found, while marks (FOR KEY SHARE) do not wait for it."""
    archived = fields.pop("archived", None)
    if archived is not None:
        # The list first, then the habit: the order PUT /habits/order takes.
        await _lock_habit_list(session, user_id)
    habit = await session.scalar(
        select(Habit)
        .where(Habit.id == habit_id, Habit.user_id == user_id)
        .with_for_update(key_share=True)
    )
    if habit is None:
        raise HabitNotFound(habit_id)
    for name, value in fields.items():
        setattr(habit, name, value)
    if archived is True and habit.archived_at is None:
        habit.archived_at = func.now()
    elif archived is False and habit.archived_at is not None:
        habit.archived_at = None
        habit.sort_order = await _last_place(session, user_id)
    await session.flush()
    await session.refresh(habit)  # archived_at comes from the database
    return habit


async def order_habits(session: AsyncSession, user_id: int, ids: list[int]) -> None:
    """PUT /habits/order: number the user's habits in the list 1, 2, … in the
    order of `ids`, and the archived ones after them, in their own order.
    Raises StaleOrder unless `ids` lists exactly the habits in the list: the
    client's list is out of date. Under _lock_habit_list, as a create, so a
    habit created at the same time is not left out of the numbering."""
    await _lock_habit_list(session, user_id)
    rows = (
        await session.execute(
            select(Habit.id, Habit.archived_at)
            .where(Habit.user_id == user_id)
            .order_by(Habit.sort_order, Habit.id)
        )
    ).all()
    listed = {row.id for row in rows if row.archived_at is None}
    if set(ids) != listed:
        raise StaleOrder()
    archived = [row.id for row in rows if row.archived_at is not None]
    for place, habit_id in enumerate([*ids, *archived], start=1):
        await session.execute(update(Habit).where(Habit.id == habit_id).values(sort_order=place))


async def delete_habit(session: AsyncSession, user_id: int, habit_id: int) -> None:
    habit = await _locked_habit(session, user_id, habit_id, for_delete=True)
    await session.delete(habit)
    await session.flush()


def _is_unique_violation(e: IntegrityError) -> bool:
    return getattr(e.orig, "sqlstate", None) == _UNIQUE_VIOLATION


async def log_habit(
    session: AsyncSession, user_id: int, habit_id: int, day: date | None = None
) -> HabitLog:
    """Mark the habit done on day, by default the user's today (in their
    timezone, #99). Raises HabitNotFound, FutureDate (day is after the
    user's today) or AlreadyLogged, also when a concurrent request marked
    the same day first."""
    today = await user_service.today(session, user_id)
    day = day or today
    habit = await _locked_habit(session, user_id, habit_id, for_delete=False)
    if day > today:
        raise FutureDate(day)
    if day < FIRST_DAY:
        raise TooEarly(day)
    log = HabitLog(habit_id=habit.id, log_date=day)
    try:
        async with session.begin_nested():
            session.add(log)
            await session.flush()
    except IntegrityError as e:
        if not _is_unique_violation(e):
            raise
        raise AlreadyLogged(day) from e
    return log


async def unlog_habit(
    session: AsyncSession, user_id: int, habit_id: int, day: date | None = None
) -> None:
    """Cancel the habit's mark for day, by default the user's today. Raises
    HabitNotFound or MarkNotFound."""
    day = day or await user_service.today(session, user_id)
    habit = await _locked_habit(session, user_id, habit_id, for_delete=False)
    deleted = await session.scalar(
        delete(HabitLog)
        .where(HabitLog.habit_id == habit.id, HabitLog.log_date == day)
        .returning(HabitLog.id)
    )
    if deleted is None:
        raise MarkNotFound(day)


async def _log_dates(session: AsyncSession, habit_id: int) -> list[date]:
    result = await session.scalars(select(HabitLog.log_date).where(HabitLog.habit_id == habit_id))
    return list(result)


async def habit_stats(session: AsyncSession, user_id: int, habit_id: int) -> HabitStats:
    """Marks and streaks of the habit, up to the user's today. Raises
    HabitNotFound."""
    habit = await get_user_habit(session, user_id, habit_id)
    dates = await _log_dates(session, habit.id)
    today = await user_service.today(session, user_id)
    schedule = HabitSchedule.of(habit)
    current, longest = calculate_streaks(dates, today, schedule)
    return HabitStats(
        habit_id=habit.id,
        total_logs=len(dates),
        current_streak=current,
        longest_streak=longest,
        streak_unit=schedule.streak_unit,
        done_today=today in dates,
    )


async def best_current_streak(session: AsyncSession, user_id: int) -> int:
    """The longest current streak in days among the user's habits in the
    list (not archived), up to
    their today. Week streaks (weekly_count habits) are left out: weeks and
    days do not compare (#263)."""
    today = await user_service.today(session, user_id)
    streaks = await habit_streaks(session, user_id, today, archived=False)
    return max((s.current for s in streaks if s.unit is StreakUnit.DAY), default=0)
