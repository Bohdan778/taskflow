"""Habits business logic. Every lookup is scoped to the owning user.

Writes do not commit: the router does. What a write answers with is flushed
and loaded before the commit, so a DELETE committed right after it cannot
turn the answer into a 500 (#81)."""

import enum
from dataclasses import dataclass
from datetime import date, timedelta
from zoneinfo import ZoneInfo

from sqlalchemy import and_, delete, exists, func, or_, select, update
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app.core.config import settings
from app.modules.habits.history import done_rate, period
from app.modules.habits.models import Habit, HabitFrequency, HabitLog
from app.modules.habits.schedule import (
    FIRST_DAY,
    HabitSchedule,
    StreakUnit,
    day_progress,
    monday_of,
)
from app.modules.habits.schemas import (
    HabitCreate,
    HabitDay,
    HabitHistory,
    HabitHistoryDay,
    HabitHistoryPage,
    HabitLogRead,
    HabitRead,
    HabitStats,
    HabitWithLogs,
)
from app.modules.habits.streaks import calculate_streaks
from app.modules.users import service as user_service
from app.modules.users.models import User


class HabitNotFound(LookupError):
    """The habit does not exist or belongs to another user."""


class FutureDate(ValueError):
    """A mark for a day after the user's today."""


class TooEarly(ValueError):
    """A mark for a day before FIRST_DAY."""


class AlreadyLogged(ValueError):
    """The habit's day already has the marks it needs (its target)."""


class MarkNotFound(LookupError):
    """The habit is not marked for that day."""


class HabitArchived(LookupError):
    """The habit is in the archive: the bot does not mark it (#201)."""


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


def done_dates(habit: Habit) -> set[date]:
    """The days the habit, its marks loaded, is done: those whose marks
    reach its target (#263)."""
    return {log.log_date for log in habit.logs if log.count >= habit.target}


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
        current, longest = calculate_streaks(list(done_dates(habit)), today, schedule)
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
        progress = day_progress(HabitSchedule.of(s.habit), done_dates(s.habit), day)
        count = next((log.count for log in s.habit.logs if log.log_date == day), 0)
        habits.append(
            HabitWithLogs(
                **HabitRead.model_validate(s.habit).model_dump(),
                logs=[HabitLogRead.model_validate(log) for log in s.habit.logs],
                day=HabitDay(
                    date=progress.day,
                    scheduled=progress.scheduled,
                    count=count,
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


async def unmarked_for_day(session: AsyncSession, user_id: int, day: date) -> list[HabitWithLogs]:
    """The habits in the list still to do on `day`, in the user's order, for
    the bot's digests and habit reminder (#201): due that day and not done,
    and for a weekly_count habit, its week not yet done either: three gym
    days of three leave nothing to remind of on the fourth."""
    return [
        h
        for h in await habits_for_day(session, user_id, day)
        if h.day.scheduled
        and not h.day.done
        and not (
            h.frequency_type is HabitFrequency.WEEKLY_COUNT and h.day.week_done >= h.day.week_target
        )
    ]


async def any_unmarked(session: AsyncSession, user_id: int, day: date) -> bool:
    """Whether unmarked_for_day would list any habit, in one EXISTS query
    that loads no marks and counts no streaks: the habit reminder asks it
    each minute of its grace before it builds the list (#279). Keep it in
    step with unmarked_for_day and day_progress."""
    monday = monday_of(day)
    done = (HabitLog.habit_id == Habit.id, HabitLog.count >= Habit.target)
    done_that_day = exists().where(*done, HabitLog.log_date == day)
    week_done = (
        select(func.count())
        .where(*done, HabitLog.log_date.between(monday, monday + timedelta(days=6)))
        .scalar_subquery()
    )
    due = or_(
        Habit.frequency_type == HabitFrequency.DAILY,
        and_(
            Habit.frequency_type == HabitFrequency.WEEKDAYS,
            Habit.frequency_value.op("&")(1 << day.weekday()) != 0,
        ),
        and_(
            Habit.frequency_type == HabitFrequency.WEEKLY_COUNT,
            week_done < Habit.frequency_value,
        ),
    )
    query = select(
        exists().where(Habit.user_id == user_id, Habit.archived_at.is_(None), due, ~done_that_day)
    )
    return bool(await session.scalar(query))


async def habit_history(
    session: AsyncSession, user_id: int, start: date | None = None, end: date | None = None
) -> HabitHistoryPage:
    """Each habit in the list, in the user's order, with its marks from
    start to end (history.period fills in what is not given) and its last
    30 days kept (history.done_rate), for the History tab (#263). The clock
    is read once, so the period and the 30 days end on the same today.
    Raises BadPeriod."""
    today = await user_service.today(session, user_id)
    start, end = period(start, end, today)
    zone = ZoneInfo((await user_service.get_settings(session, user_id)).timezone)
    habits = []
    for habit in await _list_user_habits(session, user_id, archived=False):
        made = habit.created_at.astimezone(zone).date()
        first_mark = min((log.log_date for log in habit.logs), default=made)
        kept, due = done_rate(
            HabitSchedule.of(habit), done_dates(habit), today, min(made, first_mark)
        )
        habits.append(
            HabitHistory(
                habit_id=habit.id,
                days=[
                    HabitHistoryDay(date=log.log_date, count=log.count)
                    for log in sorted(habit.logs, key=lambda log: log.log_date)
                    if start <= log.log_date <= end
                ],
                done_30d=kept,
                due_30d=due,
            )
        )
    return HabitHistoryPage(start=start, end=end, habits=habits)


async def _lock_habit_list(session: AsyncSession, user_id: int) -> None:
    """Serialize changes of the order of the user's habits until the
    transaction ends: a create reads max(sort_order) after it, so two
    habits created at once do not take the same place. The users row FOR
    NO KEY UPDATE, as tasks' lock_board: it does not hold up the inserts of
    the user's child rows (FOR KEY SHARE)."""
    await session.execute(select(User.id).where(User.id == user_id).with_for_update(key_share=True))


class TooManyHabits(ValueError):
    """The user already has settings.HABITS_MAX_PER_USER habits, archived
    ones included (#329)."""


async def create_habit(session: AsyncSession, user_id: int, data: HabitCreate) -> Habit:
    """A new habit, last in the user's list. Raises TooManyHabits; the count
    is checked under _lock_habit_list, so two creates at once cannot both
    pass it."""
    await _lock_habit_list(session, user_id)
    cap = settings.HABITS_MAX_PER_USER
    count = await session.scalar(
        select(func.count()).select_from(Habit).where(Habit.user_id == user_id)
    )
    if (count or 0) >= cap:
        raise TooManyHabits(
            f"You can have at most {cap} habits, archived ones included: delete some to add more"
        )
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


async def log_habit(
    session: AsyncSession, user_id: int, habit_id: int, day: date | None = None
) -> HabitLog:
    """Add a mark to the habit's day, by default the user's today (in their
    timezone, #99): the day's first mark makes its log, each next one adds 1
    to its count, up to the habit's target (#263). Raises HabitNotFound,
    FutureDate (day is after the user's today), TooEarly or AlreadyLogged:
    the day has its target already, also when a concurrent request made the
    last mark first. One statement, so two marks at once never lose one."""
    today = await user_service.today(session, user_id)
    day = day or today
    habit = await _locked_habit(session, user_id, habit_id, for_delete=False)
    if day > today:
        raise FutureDate(day)
    if day < FIRST_DAY:
        raise TooEarly(day)
    insert_log = insert(HabitLog).values(habit_id=habit.id, log_date=day, count=1)
    log = await session.scalar(
        insert_log.on_conflict_do_update(
            index_elements=[HabitLog.habit_id, HabitLog.log_date],
            set_={"count": HabitLog.count + 1},
            where=HabitLog.count < habit.target,
        )
        .returning(HabitLog)
        .execution_options(populate_existing=True)
    )
    if log is None:
        raise AlreadyLogged(day)
    return log


async def unlog_habit(
    session: AsyncSession, user_id: int, habit_id: int, day: date | None = None
) -> None:
    """Take back one mark of the habit's day, by default the user's today:
    the log goes with its last mark (#263). Raises HabitNotFound or
    MarkNotFound. Two at once take back two: the second UPDATE waits for
    the first and reads its count. The DELETE takes only a last mark: a
    mark committed while it waited raises the count, and then one is taken
    off it instead, rather than the day deleted with both."""
    day = day or await user_service.today(session, user_id)
    habit = await _locked_habit(session, user_id, habit_id, for_delete=False)
    of_the_day = (HabitLog.habit_id == habit.id, HabitLog.log_date == day)
    # Ends: each turn either takes a mark off or finds the day raised by a
    # mark, and a day holds at most TARGET_MAX of them.
    while True:
        left = await session.scalar(
            update(HabitLog)
            .where(*of_the_day, HabitLog.count > 1)
            .values(count=HabitLog.count - 1)
            .returning(HabitLog.count)
        )
        if left is not None:
            return
        deleted = await session.scalar(
            delete(HabitLog).where(*of_the_day, HabitLog.count == 1).returning(HabitLog.id)
        )
        if deleted is not None:
            return
        if await session.scalar(select(HabitLog.id).where(*of_the_day)) is None:
            raise MarkNotFound(day)


async def _done_dates(session: AsyncSession, habit: Habit) -> list[date]:
    """The days the habit is done, as done_dates, without loading its marks."""
    result = await session.scalars(
        select(HabitLog.log_date).where(
            HabitLog.habit_id == habit.id, HabitLog.count >= habit.target
        )
    )
    return list(result)


async def habit_stats(session: AsyncSession, user_id: int, habit_id: int) -> HabitStats:
    """Marks and streaks of the habit, up to the user's today. Raises
    HabitNotFound."""
    habit = await get_user_habit(session, user_id, habit_id)
    dates = await _done_dates(session, habit)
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


class TapOutcome(enum.StrEnum):
    MARKED = "marked"  # one mark added
    UNMARKED = "unmarked"  # one mark taken back
    ALREADY = "already"  # a concurrent tap reached the target first
    NOTHING = "nothing"  # a concurrent tap took the last mark first


@dataclass(frozen=True)
class Tap:
    outcome: TapOutcome
    name: str
    count: int  # the day's marks after the tap
    target: int


async def tap_habit(session: AsyncSession, user_id: int, habit_id: int, day: date) -> Tap:
    """A tap on the habit's button in the bot (#201): one more mark while the
    day is below its target, one taken back once it reaches it, so a plain
    habit toggles. The same marks as POST and DELETE /logs. Raises
    HabitNotFound, HabitArchived (nothing is written), FutureDate, TooEarly."""
    habit = await _locked_habit(session, user_id, habit_id, for_delete=False)
    if habit.archived_at is not None:
        raise HabitArchived(habit_id)
    of_the_day = (HabitLog.habit_id == habit.id, HabitLog.log_date == day)
    count = await session.scalar(select(HabitLog.count).where(*of_the_day)) or 0
    try:
        if count < habit.target:
            await log_habit(session, user_id, habit_id, day)
            outcome = TapOutcome.MARKED
        else:
            await unlog_habit(session, user_id, habit_id, day)
            outcome = TapOutcome.UNMARKED
    except AlreadyLogged:
        outcome = TapOutcome.ALREADY
    except MarkNotFound:
        outcome = TapOutcome.NOTHING
    after = await session.scalar(select(HabitLog.count).where(*of_the_day)) or 0
    return Tap(outcome, habit.name, after, habit.target)
