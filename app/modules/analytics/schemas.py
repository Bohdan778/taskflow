from datetime import date
from typing import Annotated, Literal

from pydantic import BaseModel, Field, model_validator

from app.modules.habits.schedule import StreakUnit


class AnalyticsOverview(BaseModel):
    """Current totals; not tied to a period."""

    tasks_total: int
    tasks_completed: int
    tasks_pending: int
    habits_total: int
    # In days: week streaks of weekly_count habits are left out (#263).
    best_current_streak: int
    upcoming_events: int


# Dates the API accepts: a period around them, its local midnights in any
# timezone (UTC±14) and the day after it must still be valid datetimes.
EARLIEST_DAY = date(2, 1, 1)
LATEST_DAY = date(9998, 12, 31)
# A custom range is at most this many days, both ends included.
MAX_RANGE_DAYS = 366

PeriodKind = Literal["week", "month", "year"]
Day = Annotated[date, Field(ge=EARLIEST_DAY, le=LATEST_DAY)]


class PeriodQuery(BaseModel):
    """Query of GET /analytics/period: either period (the week, month or year
    that contains date, by default the user's today) or a custom range from
    start to end, both days included. Days are the user's, in the timezone
    from their settings."""

    period: PeriodKind | None = None
    date: Day | None = None
    start: Day | None = None
    end: Day | None = None

    @model_validator(mode="after")
    def one_way_to_give_the_period(self):
        if self.period is not None:
            if self.start is not None or self.end is not None:
                raise ValueError("give either period (and date) or start and end, not both")
        elif self.start is None or self.end is None:
            raise ValueError("give period (and date) or both start and end")
        elif self.date is not None:
            raise ValueError("date goes with period")
        elif self.end < self.start:
            raise ValueError("end must not be before start")
        elif (self.end - self.start).days + 1 > MAX_RANGE_DAYS:
            raise ValueError(f"a custom range is at most {MAX_RANGE_DAYS} days")
        return self


class TaskFigures(BaseModel):
    created: int
    completed: int
    completion_rate: float | None
    overdue: int


class TrendBucket(BaseModel):
    """One day, or one week from its Monday (the first one cut at the period
    start): tasks created and completed in it."""

    start: date
    created: int
    completed: int


class ProjectFigures(BaseModel):
    """Tasks created and completed in the period, by the task's project now;
    project_id null for tasks without a project."""

    project_id: int | None
    name: str | None
    created: int
    completed: int


class TimeAllocation(BaseModel):
    """Minutes of events inside the period, by the project of the event's
    task now; project_id null for events without a task or project."""

    project_id: int | None
    name: str | None
    minutes: int


class HabitFigures(BaseModel):
    """Days done inside the period (marks reaching the target, #263); streaks
    up to the user's today."""

    habit_id: int
    name: str
    marks: int
    current_streak: int
    longest_streak: int
    # Days, or weeks for a weekly_count habit (#263).
    streak_unit: StreakUnit


class AnalyticsPeriod(BaseModel):
    """Figures for a period; see README, "Analytics", for each formula."""

    period: PeriodKind | Literal["custom"]
    start: date
    end: date
    timezone: str
    granularity: Literal["day", "week"]
    tasks: TaskFigures
    trend: list[TrendBucket]
    projects: list[ProjectFigures]
    time_allocation: list[TimeAllocation]
    habits: list[HabitFigures]
