from collections import Counter
from datetime import date, timedelta

from app.modules.habits.models import HabitFrequency
from app.modules.habits.schedule import DAILY, HabitSchedule, monday_of

DAY = timedelta(days=1)
WEEK = timedelta(days=7)


def calculate_streaks(
    log_dates: list[date], today: date, schedule: HabitSchedule = DAILY
) -> tuple[int, int]:
    """(current streak, longest streak) by the habit's schedule (#263).

    Daily and set days: due days marked in a row; a day the habit is not due
    neither counts nor breaks it. A weekly_count habit's streak is in weeks
    (Monday to Sunday) with at least its N marks. The current streak counts
    up to today; today, or this week, not yet done does not break it. Marks
    after today (left by a move to a timezone further west) do not count.

    The loops follow the marks, not the calendar, so a mark long ago costs
    no walk over the days since (#265)."""
    dates = {day for day in log_dates if day <= today}
    if schedule.kind is HabitFrequency.WEEKLY_COUNT:
        return _week_streaks(dates, today, schedule.week_target)
    return _day_streaks(dates, today, schedule)


def _no_due_day_between(first: date, last: date, schedule: HabitSchedule) -> bool:
    """Whether no day strictly between first and last is due. Seven days
    between hold every weekday, and every schedule has a due weekday."""
    if (last - first).days > 7:
        return False
    day = first + DAY
    while day < last:
        if schedule.is_scheduled(day):
            return False
        day += DAY
    return True


def _day_streaks(dates: set[date], today: date, schedule: HabitSchedule) -> tuple[int, int]:
    due = sorted(day for day in dates if schedule.is_scheduled(day))
    if not due:
        return 0, 0

    longest = run = 1
    for previous, day in zip(due, due[1:], strict=False):
        run = run + 1 if _no_due_day_between(previous, day, schedule) else 1
        longest = max(longest, run)

    # run is the one that ends at the last due mark: still current if no due
    # day after it was missed, today aside.
    current = run if due[-1] == today or _no_due_day_between(due[-1], today, schedule) else 0
    return current, longest


def _week_streaks(dates: set[date], today: date, target: int) -> tuple[int, int]:
    marks = Counter(monday_of(day) for day in dates)
    weeks = sorted(week for week, count in marks.items() if count >= target)
    if not weeks:
        return 0, 0

    longest = run = 1
    for previous, week in zip(weeks, weeks[1:], strict=False):
        run = run + 1 if week - previous == WEEK else 1
        longest = max(longest, run)

    this_week = monday_of(today)
    current = run if weeks[-1] in (this_week, this_week - WEEK) else 0
    return current, longest
