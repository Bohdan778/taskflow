from datetime import date, datetime
from datetime import date as date_  # HabitDay has a field named date
from typing import Annotated, Self

from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    StringConstraints,
    field_validator,
    model_validator,
)

from app.core.limits import Description
from app.modules.habits.models import (
    TARGET_MAX,
    WEEKDAYS_MASK_MAX,
    WEEKLY_COUNT_MAX,
    HabitColor,
    HabitFrequency,
    HabitIcon,
    HabitTimeOfDay,
)
from app.modules.habits.schedule import StreakUnit
from app.schemas.common import NotSent

NAME_MAX = 100  # habits.name is String(100)
Name = Annotated[str, StringConstraints(min_length=1, max_length=NAME_MAX)]
# For a weekly_count habit the marks a week needs, for a weekdays habit the
# mask of its days (bit 0 Monday … bit 6 Sunday); null for a daily habit.
FrequencyValue = Annotated[int, Field(ge=1, le=WEEKDAYS_MASK_MAX)]
# The marks a day needs: more than 1 makes a quantity habit, marked +1 at a
# time (#263).
Target = Annotated[int, Field(ge=1, le=TARGET_MAX)]


def check_frequency(kind: HabitFrequency, value: int | None) -> None:
    """Raise ValueError unless value fits the frequency type."""
    if kind is HabitFrequency.DAILY:
        if value is not None:
            raise ValueError("frequency_value must be null for a daily habit")
    elif kind is HabitFrequency.WEEKLY_COUNT:
        if value is None or not 1 <= value <= WEEKLY_COUNT_MAX:
            raise ValueError(f"frequency_value must be 1 to {WEEKLY_COUNT_MAX} for weekly_count")
    elif value is None:
        raise ValueError("frequency_value must be the mask of the days for weekdays")


class HabitCreate(BaseModel):
    name: Name
    description: Description | None = None
    color: HabitColor | None = None
    icon: HabitIcon | None = None
    frequency_type: HabitFrequency = HabitFrequency.DAILY
    frequency_value: FrequencyValue | None = None
    time_of_day: HabitTimeOfDay = HabitTimeOfDay.ANYTIME
    target: Target = 1

    @model_validator(mode="after")
    def frequency_adds_up(self) -> Self:
        check_frequency(self.frequency_type, self.frequency_value)
        return self


class HabitUpdate(BaseModel):
    """PATCH /habits/{id}: only the fields sent change. The frequency is sent
    as a pair, frequency_type with frequency_value (null for daily)."""

    name: Name | NotSent = None
    description: Description | None = None
    color: HabitColor | None = None
    icon: HabitIcon | None = None
    frequency_type: HabitFrequency | NotSent = None
    frequency_value: FrequencyValue | None = None
    time_of_day: HabitTimeOfDay | NotSent = None
    # Marks already made stay: a day counts by the new target.
    target: Target | NotSent = None
    # true puts the habit in the archive (archived_at is set the first time),
    # false brings it back, last in the list.
    archived: bool | NotSent = None

    @field_validator("name", "frequency_type", "time_of_day", "target", "archived")
    @classmethod
    def not_null(cls, v):
        if v is None:
            raise ValueError("cannot be null")
        return v

    @model_validator(mode="after")
    def frequency_adds_up(self) -> Self:
        sent = {"frequency_type", "frequency_value"} & self.model_fields_set
        if len(sent) == 1:
            raise ValueError("send frequency_type and frequency_value together")
        if self.frequency_type is not None:
            check_frequency(self.frequency_type, self.frequency_value)
        return self


class HabitOrder(BaseModel):
    """PUT /habits/order: the ids of the user's habits in the list (not
    archived), each once, in the new order."""

    ids: list[int]

    @field_validator("ids")
    @classmethod
    def each_once(cls, v: list[int]) -> list[int]:
        if len(set(v)) != len(v):
            raise ValueError("each habit once")
        return v


class HabitRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    name: str
    description: str | None
    color: HabitColor | None
    icon: HabitIcon | None
    frequency_type: HabitFrequency
    frequency_value: int | None
    time_of_day: HabitTimeOfDay
    target: int
    sort_order: int
    archived_at: datetime | None
    created_at: datetime


class HabitLogRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    log_date: date
    # The marks of that day; the day is done once count >= the habit's target.
    count: int


class HabitDay(BaseModel):
    """The habit on the day GET /habits was asked for (#263)."""

    date: date_
    # Whether the habit is due that day; a weekly_count habit always is.
    scheduled: bool
    # The marks of that day (0 if none), and whether they reach the target.
    count: int
    done: bool
    # Marks on due days of that day's week (Monday to Sunday), and how many
    # the week needs: 7, the number of set days, or N.
    week_done: int
    week_target: int


class HabitWithLogs(HabitRead):
    logs: list[HabitLogRead]
    day: HabitDay
    # Up to the user's today, as in HabitStats: the list needs no /stats
    # request per habit (#178).
    current_streak: int
    longest_streak: int
    # Days, or weeks for a weekly_count habit (#263).
    streak_unit: StreakUnit


class HabitStats(BaseModel):
    habit_id: int
    # Days done: with count >= target.
    total_logs: int
    current_streak: int
    longest_streak: int
    streak_unit: StreakUnit
    done_today: bool


class HabitHistoryDay(BaseModel):
    date: date_
    # The day's marks; done once they reach the habit's target.
    count: int


class HabitHistory(BaseModel):
    habit_id: int
    # The days of the period with marks, by date; days without marks are left out.
    days: list[HabitHistoryDay]
    # The last 30 days up to the user's today, whatever the period: the marks
    # due (due days, or N a week for weekly_count) and those kept. Today, or
    # this week, counts once it is done (see history.done_rate).
    done_30d: int
    due_30d: int


class HabitHistoryPage(BaseModel):
    """The habits in the list (not archived), in the user's order, over
    start..end."""

    start: date_
    end: date_
    habits: list[HabitHistory]
