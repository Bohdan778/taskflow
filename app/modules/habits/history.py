"""How much of its last 30 days a habit kept, for the History tab (#263)."""

from datetime import date, timedelta

from app.modules.habits.models import HabitFrequency
from app.modules.habits.schedule import HabitSchedule, monday_of

RATE_DAYS = 30
# The longest period GET /habits/history gives: 53 weeks, a year from any
# Monday.
HISTORY_MAX_DAYS = 53 * 7
# The History tab's period by default: this week and the 19 before it.
HISTORY_WEEKS = 20

DAY = timedelta(days=1)
WEEK = timedelta(days=7)


class BadPeriod(ValueError):
    """A period that ends before it starts, or longer than HISTORY_MAX_DAYS."""


def period(start: date | None, end: date | None, today: date) -> tuple[date, date]:
    """The period asked for, its missing ends filled in: by default the
    HISTORY_WEEKS weeks up to the end (this week's included), and the end
    today. Raises BadPeriod."""
    end = end or today
    start = start or monday_of(end) - (HISTORY_WEEKS - 1) * WEEK
    if not start <= end <= start + (HISTORY_MAX_DAYS - 1) * DAY:
        raise BadPeriod(start, end)
    return start, end


def done_rate(
    schedule: HabitSchedule, done: set[date], today: date, first_day: date
) -> tuple[int, int]:
    """(done, due) over the last RATE_DAYS days up to today, from first_day
    (the day the habit was made, or its first mark if earlier) on.

    A daily or set-days habit: its due days, and those done. Today is not
    over: not done yet, it is not counted. A weekly_count habit: each week
    starting in those days needs its N marks; done counts its marks up to N.
    This week, still under way, is counted once it has its N."""
    start = max(today - (RATE_DAYS - 1) * DAY, first_day)
    if schedule.kind is HabitFrequency.WEEKLY_COUNT:
        return _week_rate(schedule.week_target, done, today, start)
    kept = due = 0
    day = start
    while day <= today:
        if schedule.is_scheduled(day) and (day != today or day in done):
            due += 1
            kept += day in done
        day += DAY
    return kept, due


def _week_rate(target: int, done: set[date], today: date, start: date) -> tuple[int, int]:
    kept = due = 0
    monday = monday_of(start)
    if monday < start:
        monday += WEEK
    while monday <= today:
        marks = sum(monday + n * DAY in done for n in range(7))
        if monday != monday_of(today) or marks >= target:
            due += target
            kept += min(marks, target)
        monday += WEEK
    return kept, due
