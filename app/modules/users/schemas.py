from datetime import datetime, time
from importlib.resources import files
from typing import Annotated

from pydantic import AfterValidator, BaseModel, ConfigDict, EmailStr, Field, field_validator

from app.modules.users.models import MAX_LEAD_MINUTES
from app.schemas.common import NotSent

# The zone names of the pinned tzdata package: the same list on every OS.
# zoneinfo's own lookup is not enough: on Windows it accepts "europe/kyiv"
# (case-insensitive file system), and it can load non-zones like "localtime".
_IANA_ZONES = frozenset(files("tzdata").joinpath("zones").read_text(encoding="utf-8").split())


def _check_timezone(value: str) -> str:
    if value not in _IANA_ZONES:
        raise ValueError("unknown timezone; use an IANA name such as Europe/Kyiv")
    return value


Timezone = Annotated[str, Field(max_length=64), AfterValidator(_check_timezone)]


def _local_time(value: time) -> time:
    if value.tzinfo is not None:
        raise ValueError("a time of day without an offset; it is read in the user's timezone")
    return value


def _unique_sorted(days: list[int]) -> list[int]:
    return sorted(set(days))


# A time of day in the user's timezone, such as "09:00".
LocalTime = Annotated[time, AfterValidator(_local_time)]
# ISO weekdays, Monday 1 .. Sunday 7; duplicates are dropped and the list sorted.
WorkDays = Annotated[
    list[Annotated[int, Field(ge=1, le=7)]],
    Field(min_length=1, max_length=7 * 4),
    AfterValidator(_unique_sorted),
]
# Minutes before a deadline or an event start that a reminder goes out.
LeadMinutes = Annotated[int, Field(ge=1, le=MAX_LEAD_MINUTES)]


class UserRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    email: EmailStr
    # When the address was confirmed by the link of an email (#208), or null:
    # the app then asks to confirm it, and a forgotten password cannot be reset.
    email_verified_at: datetime | None
    created_at: datetime


class UserSettingsRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    timezone: str = Field(description="IANA timezone name, such as Europe/Kyiv. New users get UTC.")
    work_day_start: time = Field(description="Start of the working day, local time. Default 09:00.")
    work_day_end: time = Field(
        description="End of the working day, local time: after the start, or 00:00 for the end "
        "of the day (midnight). Default 18:00."
    )
    work_days: list[int] = Field(
        description="Working ISO weekdays (Monday 1 .. Sunday 7). Default Monday to Friday."
    )
    remind_task_due: bool = Field(
        description="Telegram reminder before a task's deadline. Default on."
    )
    task_due_lead_minutes: int = Field(
        description="Minutes before the deadline that it is sent, 1 to 1440. Default 60."
    )
    remind_event_start: bool = Field(
        description="Telegram reminder before an event starts. Default on."
    )
    event_start_lead_minutes: int = Field(
        description="Minutes before the start that it is sent, 1 to 1440. Default 15."
    )
    morning_plan: bool = Field(
        description="The day's tasks and events in Telegram at work_day_start, on work days. "
        "Default on."
    )
    evening_summary: bool = Field(
        description="What was done and what is left, in Telegram at work_day_end, on work days. "
        "Default on."
    )
    remind_habits: bool = Field(
        description="The habits due today and not yet marked, in Telegram at "
        "habit_reminder_time, every day. Default on."
    )
    habit_reminder_time: time = Field(
        description="When the habit reminder is sent, local time. Default 20:00."
    )
    updated_at: datetime


class UserSettingsUpdate(BaseModel):
    """Body of PATCH /users/me/settings: only the fields sent are changed.
    The working day must end after it starts, or at 00:00, the end of the
    day (16:00-00:00); overnight hours such as 22:00-06:00 are not
    supported. A field not sent keeps its stored value for that check."""

    timezone: Timezone | NotSent = None
    work_day_start: LocalTime | NotSent = None
    work_day_end: LocalTime | NotSent = None
    work_days: WorkDays | NotSent = None
    remind_task_due: bool | NotSent = None
    task_due_lead_minutes: LeadMinutes | NotSent = None
    remind_event_start: bool | NotSent = None
    event_start_lead_minutes: LeadMinutes | NotSent = None
    morning_plan: bool | NotSent = None
    evening_summary: bool | NotSent = None
    remind_habits: bool | NotSent = None
    habit_reminder_time: LocalTime | NotSent = None

    @field_validator(
        "timezone",
        "work_day_start",
        "work_day_end",
        "work_days",
        "remind_task_due",
        "task_due_lead_minutes",
        "remind_event_start",
        "event_start_lead_minutes",
        "morning_plan",
        "evening_summary",
        "remind_habits",
        "habit_reminder_time",
    )
    @classmethod
    def not_null(cls, v):
        if v is None:
            raise ValueError("cannot be null")
        return v
