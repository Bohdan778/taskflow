from datetime import UTC, datetime, timedelta
from typing import Annotated

from pydantic import (
    BaseModel,
    ConfigDict,
    Field,
    StringConstraints,
    field_validator,
    model_validator,
)

from app.core.database import INT_MAX
from app.core.limits import Description
from app.modules.users.schemas import LocalTime
from app.schemas.common import BodyId, NotSent, UtcDatetime

TITLE_MAX = 200  # schedule_events.title is String(200)
Title = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=TITLE_MAX)]


class ScheduleEventCreate(BaseModel):
    title: Title
    description: Description | None = None
    start_time: UtcDatetime
    end_time: UtcDatetime
    task_id: BodyId | None = None  # one of the user's tasks; an event may have none

    @model_validator(mode="after")
    def end_after_start(self):
        if self.end_time <= self.start_time:
            raise ValueError("end_time must be after start_time")
        return self


class ScheduleEventRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    title: str
    description: str | None
    start_time: datetime
    end_time: datetime
    task_id: int | None


class ScheduleEventUpdate(BaseModel):
    """Only the fields sent change. null clears description and task_id;
    title, start_time and end_time cannot be null. end_time must stay after
    start_time, the stored value standing in for the one not sent."""

    title: Title | NotSent = None
    description: Description | None = None
    start_time: UtcDatetime | NotSent = None
    end_time: UtcDatetime | NotSent = None
    task_id: BodyId | None = None

    @field_validator("title", "start_time", "end_time")
    @classmethod
    def not_null(cls, v):
        if v is None:
            raise ValueError("cannot be null")
        return v


# The most events GET /schedule returns at once, and its page without a limit.
EVENTS_PAGE_MAX = 500


class EventListQuery(BaseModel):
    """Query of GET /schedule: only events that intersect [start, end), when
    given (an event that only touches the range is not in it). Either bound
    may be left out. One page of at most `limit` events (#329): X-Total-Count
    says how many match, offset reaches the rest."""

    start: UtcDatetime | None = None
    end: UtcDatetime | None = None
    limit: int = Field(default=EVENTS_PAGE_MAX, ge=1, le=EVENTS_PAGE_MAX)
    offset: int = Field(default=0, ge=0, le=INT_MAX)  # beyond it pages are empty

    @model_validator(mode="after")
    def end_after_start(self):
        if self.start is not None and self.end is not None and self.end <= self.start:
            raise ValueError("end must be after start")
        return self


FREE_SLOTS_MAX_RANGE = timedelta(days=31)
# The range must keep a day's margin from both ends of the datetime range:
# its local dates (UTC±14) and the day after the last one must exist.
FREE_SLOTS_EARLIEST = datetime(1, 1, 2, tzinfo=UTC)
FREE_SLOTS_LATEST = datetime(9999, 12, 30, tzinfo=UTC)


class FreeSlotsQuery(BaseModel):
    """Query of GET /schedule/free-slots: free time in [start, end) within
    the user's working hours and days (settings), in the user's timezone.
    work_start / work_end replace the stored hours for this request only;
    a work_end of 00:00 is the end of the day."""

    start: UtcDatetime
    end: UtcDatetime
    min_duration: int = Field(default=30, ge=1, le=24 * 60, description="Minutes.")
    work_start: LocalTime | None = Field(
        default=None,
        description="Start of the working day for this request only, local time. "
        "Default: the stored work_day_start.",
    )
    work_end: LocalTime | None = Field(
        default=None,
        description="End of the working day for this request only, local time: after the "
        "start, or 00:00 for the end of the day (midnight). Default: the stored work_day_end.",
    )

    @model_validator(mode="after")
    def bounded_range(self):
        if self.end <= self.start:
            raise ValueError("end must be after start")
        if self.end - self.start > FREE_SLOTS_MAX_RANGE:
            raise ValueError("the range must not exceed 31 days")
        if self.start < FREE_SLOTS_EARLIEST or self.end > FREE_SLOTS_LATEST:
            raise ValueError("the range must be within 0001-01-02 and 9999-12-30 (UTC)")
        return self


class FreeSlot(BaseModel):
    start_time: datetime
    end_time: datetime
