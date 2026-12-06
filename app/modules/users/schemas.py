from datetime import datetime, time
from importlib.resources import files
from typing import Annotated

from pydantic import AfterValidator, BaseModel, ConfigDict, EmailStr, Field, field_validator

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


class UserRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    email: EmailStr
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

    @field_validator("timezone", "work_day_start", "work_day_end", "work_days")
    @classmethod
    def not_null(cls, v):
        if v is None:
            raise ValueError("cannot be null")
        return v
