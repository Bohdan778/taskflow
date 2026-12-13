"""Streaks by a habit's frequency, and its schedule (#263). Pure functions:
no database. 2026-03-02 is a Monday."""

import time
from datetime import date, timedelta

import pytest

from app.modules.habits.models import HabitFrequency
from app.modules.habits.schedule import HabitSchedule, day_progress, monday_of
from app.modules.habits.streaks import calculate_streaks

DAILY = HabitSchedule(HabitFrequency.DAILY, None)
WORKDAYS = HabitSchedule(HabitFrequency.WEEKDAYS, 0b0011111)  # Monday to Friday
MON_WED_FRI = HabitSchedule(HabitFrequency.WEEKDAYS, 0b0010101)
THREE_A_WEEK = HabitSchedule(HabitFrequency.WEEKLY_COUNT, 3)

MON = date(2026, 3, 2)


def days(*offsets: int) -> list[date]:
    """Days counted from Monday 2 March 2026."""
    return [MON + timedelta(days=n) for n in offsets]


def test_monday_of_a_week():
    assert [monday_of(d) for d in days(0, 3, 6, 7)] == days(0, 0, 0, 7)


@pytest.mark.parametrize(
    "schedule, scheduled",
    [
        (DAILY, [True] * 7),
        (WORKDAYS, [True] * 5 + [False] * 2),
        (MON_WED_FRI, [True, False, True, False, True, False, False]),
        (THREE_A_WEEK, [True] * 7),
    ],
)
def test_which_days_a_habit_is_due(schedule, scheduled):
    assert [schedule.is_scheduled(d) for d in days(*range(7))] == scheduled


@pytest.mark.parametrize(
    "schedule, target", [(DAILY, 7), (WORKDAYS, 5), (MON_WED_FRI, 3), (THREE_A_WEEK, 3)]
)
def test_what_a_week_needs(schedule, target):
    assert schedule.week_target == target


# Daily: as before #263.


def test_daily_streak_counts_days_in_a_row():
    assert calculate_streaks(days(0, 1, 2, 4, 5), days(5)[0], DAILY) == (2, 3)


def test_daily_streak_is_not_broken_by_today_not_yet_marked():
    assert calculate_streaks(days(3, 4), days(5)[0], DAILY) == (2, 2)


def test_daily_streak_is_broken_by_a_missed_yesterday():
    assert calculate_streaks(days(2, 3), days(5)[0], DAILY) == (0, 2)


def test_daily_is_the_default_schedule():
    assert calculate_streaks(days(3, 4), days(5)[0]) == (2, 2)


def test_no_marks_no_streak():
    for schedule in (DAILY, WORKDAYS, THREE_A_WEEK):
        assert calculate_streaks([], MON, schedule) == (0, 0)


# Set days of the week.


def test_weekend_off_does_not_break_a_workdays_streak():
    # Monday to Friday, then Monday again: today is Tuesday, not marked yet.
    assert calculate_streaks(days(0, 1, 2, 3, 4, 7), days(8)[0], WORKDAYS) == (6, 6)


def test_a_missed_workday_breaks_the_streak():
    # Thursday missed.
    assert calculate_streaks(days(0, 1, 2, 4, 7), days(7)[0], WORKDAYS) == (2, 3)


def test_on_a_day_off_the_streak_counts_up_to_the_last_due_day():
    # Today is Sunday: Friday was the last due day.
    assert calculate_streaks(days(2, 3, 4), days(6)[0], WORKDAYS) == (3, 3)


def test_a_mark_on_a_day_off_neither_counts_nor_breaks():
    # Saturday marked as an extra; the streak runs Thursday, Friday, Monday.
    assert calculate_streaks(days(3, 4, 5, 7), days(7)[0], WORKDAYS) == (3, 3)


def test_marks_only_on_days_off_make_no_streak():
    assert calculate_streaks(days(5, 6), days(6)[0], WORKDAYS) == (0, 0)


def test_mon_wed_fri_skips_the_days_between():
    assert calculate_streaks(days(0, 2, 4, 7), days(8)[0], MON_WED_FRI) == (4, 4)


def test_today_due_and_not_yet_marked_does_not_break_a_weekdays_streak():
    # Wednesday is due and not marked yet; Monday was.
    assert calculate_streaks(days(0), days(2)[0], MON_WED_FRI) == (1, 1)


# N times a week: the streak is in weeks.


def test_weeks_that_reach_the_target_in_a_row():
    marks = days(0, 2, 4) + days(7, 8, 13) + days(14, 15, 16)
    assert calculate_streaks(marks, days(16)[0], THREE_A_WEEK) == (3, 3)


def test_the_current_week_does_not_break_the_streak_until_it_ends():
    # Two full weeks, and one mark so far this week (Tuesday).
    marks = days(0, 1, 2) + days(7, 9, 11) + days(14)
    assert calculate_streaks(marks, days(15)[0], THREE_A_WEEK) == (2, 2)


def test_a_week_short_of_the_target_breaks_the_streak():
    marks = days(0, 1, 2) + days(7, 9) + days(14, 15, 16)
    assert calculate_streaks(marks, days(16)[0], THREE_A_WEEK) == (1, 1)


def test_the_week_runs_monday_to_sunday():
    # Sunday and the next Monday are in different weeks: neither week has 3.
    marks = days(5, 6, 7)
    assert calculate_streaks(marks, days(13)[0], THREE_A_WEEK) == (0, 0)
    # Friday to Sunday all in one week: that week counts.
    assert calculate_streaks(days(4, 5, 6), days(6)[0], THREE_A_WEEK) == (1, 1)


def test_a_missed_last_week_ends_the_current_streak_but_not_the_longest():
    marks = days(0, 1, 2) + days(7, 8, 9)
    assert calculate_streaks(marks, days(21)[0], THREE_A_WEEK) == (0, 2)


def test_a_long_gap_costs_no_walk_over_its_days():
    """A mark centuries back must not make the server walk every day since
    (#265 review): the streak loops follow the marks, not the calendar."""
    marks = [date(1, 1, 1), MON]
    started = time.perf_counter()
    for schedule in (DAILY, WORKDAYS, THREE_A_WEEK):
        calculate_streaks(marks, MON, schedule)
    assert time.perf_counter() - started < 0.05
    assert calculate_streaks(marks, MON) == (1, 1)


def test_marks_after_today_do_not_count():
    """After a move to a timezone further west a mark can sit on the user's
    tomorrow: it must not join yesterday's mark over an unmarked today."""
    wednesday = MON + timedelta(days=2)
    marks = [MON + timedelta(days=1), wednesday + timedelta(days=1)]

    assert calculate_streaks(marks, wednesday) == (1, 1)
    assert calculate_streaks(marks, wednesday, THREE_A_WEEK) == (0, 0)


def test_day_progress_counts_only_due_days_of_the_week():
    saturday = MON + timedelta(days=5)
    marks = {MON + timedelta(days=offset) for offset in range(6)}

    progress = day_progress(WORKDAYS, marks, saturday)

    assert (progress.scheduled, progress.done) == (False, True)
    assert (progress.week_done, progress.week_target) == (5, 5)


def test_day_progress_of_a_weekly_count_habit():
    # Sunday the day before is last week; the Monday after is next week.
    marks = {MON - timedelta(days=1), MON, MON + timedelta(days=3), MON + timedelta(days=7)}

    progress = day_progress(THREE_A_WEEK, marks, MON + timedelta(days=2))

    assert (progress.scheduled, progress.done) == (True, False)
    assert (progress.week_done, progress.week_target) == (2, 3)
