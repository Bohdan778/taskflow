"""When a habit is due, from its frequency (#263). Weeks run Monday to
Sunday, as on the calendar screens."""

from dataclasses import dataclass
from datetime import date, timedelta
from enum import StrEnum

from app.modules.habits.models import Habit, HabitFrequency


class StreakUnit(StrEnum):
    """What a streak counts: due days, or weeks for a weekly_count habit."""

    DAY = "day"
    WEEK = "week"


# The days a habit's day can be: a mark before FIRST_DAY is refused, and GET
# /habits?date= takes only days between the two (#265).
FIRST_DAY = date(2000, 1, 1)
LAST_DAY = date(2100, 12, 31)


def monday_of(day: date) -> date:
    return day - timedelta(days=day.weekday())


@dataclass(frozen=True)
class HabitSchedule:
    """A habit's frequency_type and frequency_value (see HabitFrequency)."""

    kind: HabitFrequency
    value: int | None

    @classmethod
    def of(cls, habit: Habit) -> "HabitSchedule":
        return cls(habit.frequency_type, habit.frequency_value)

    def is_scheduled(self, day: date) -> bool:
        """Whether the habit is due on day. Any day can count towards a
        weekly_count habit's marks, so every day is."""
        if self.kind is HabitFrequency.WEEKDAYS:
            return bool((self.value or 0) >> day.weekday() & 1)
        return True

    @property
    def streak_unit(self) -> StreakUnit:
        if self.kind is HabitFrequency.WEEKLY_COUNT:
            return StreakUnit.WEEK
        return StreakUnit.DAY

    @property
    def week_target(self) -> int:
        """The marks a week needs: every day, each set day, or N."""
        if self.kind is HabitFrequency.WEEKLY_COUNT:
            return self.value or 0
        if self.kind is HabitFrequency.WEEKDAYS:
            return (self.value or 0).bit_count()
        return 7


@dataclass(frozen=True)
class DayProgress:
    """What a habit looks like on one day: whether it is due, whether it is
    marked, and its marks against its target in that day's week."""

    day: date
    scheduled: bool
    done: bool
    week_done: int
    week_target: int


def day_progress(schedule: HabitSchedule, log_dates: set[date], day: date) -> DayProgress:
    """Only due days count towards the week: a Saturday mark of a Monday to
    Friday habit does not make 6 of 5."""
    monday = monday_of(day)
    week = (monday + timedelta(days=i) for i in range(7))
    return DayProgress(
        day=day,
        scheduled=schedule.is_scheduled(day),
        done=day in log_dates,
        week_done=sum(d in log_dates and schedule.is_scheduled(d) for d in week),
        week_target=schedule.week_target,
    )


DAILY = HabitSchedule(HabitFrequency.DAILY, None)
