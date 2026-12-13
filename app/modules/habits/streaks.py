from collections import Counter
from datetime import date, timedelta

from app.modules.habits.models import HabitFrequency
from app.modules.habits.schedule import DAILY, HabitSchedule, monday_of

WEEK = timedelta(days=7)


def calculate_streaks(
    log_dates: list[date], today: date, schedule: HabitSchedule = DAILY
) -> tuple[int, int]:
    """(current streak, longest streak) by the habit's schedule (#263).

    Daily and set days: due days marked in a row; a day the habit is not due
    neither counts nor breaks it. A weekly_count habit's streak is in weeks
    (Monday to Sunday) with at least its N marks. The current streak counts
    up to today; today, or this week, not yet done does not break it."""
    if not log_dates:
        return 0, 0
    if schedule.kind is HabitFrequency.WEEKLY_COUNT:
        return _week_streaks(log_dates, today, schedule.week_target)
    return _day_streaks(set(log_dates), today, schedule)


def _day_streaks(done: set[date], today: date, schedule: HabitSchedule) -> tuple[int, int]:
    first, last = min(done), max(max(done), today)

    longest = run = 0
    day = first
    while day <= last:
        if schedule.is_scheduled(day):
            if day in done:
                run += 1
                longest = max(longest, run)
            elif day != today:
                run = 0
        day += timedelta(days=1)

    current = 0
    day = today if today in done else today - timedelta(days=1)
    while day >= first:
        if schedule.is_scheduled(day):
            if day not in done:
                break
            current += 1
        day -= timedelta(days=1)
    return current, longest


def _week_streaks(log_dates: list[date], today: date, target: int) -> tuple[int, int]:
    marks = Counter(monday_of(day) for day in set(log_dates))
    first, this_week = min(marks), monday_of(today)
    last = max(max(marks), this_week)

    longest = run = 0
    week = first
    while week <= last:
        if marks[week] >= target:
            run += 1
            longest = max(longest, run)
        elif week != this_week:
            run = 0
        week += WEEK

    current = 0
    week = this_week if marks[this_week] >= target else this_week - WEEK
    while marks[week] >= target:
        current += 1
        week -= WEEK
    return current, longest
