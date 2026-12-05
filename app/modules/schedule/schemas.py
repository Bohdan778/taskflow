from datetime import datetime
from typing import Annotated

from pydantic import BaseModel, ConfigDict, StringConstraints, field_validator, model_validator

from app.schemas.common import BodyId, UtcDatetime

TITLE_MAX = 200  # schedule_events.title is String(200)
Title = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=TITLE_MAX)]


class ScheduleEventCreate(BaseModel):
    title: Title
    description: str | None = None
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

    title: Title | None = None
    description: str | None = None
    start_time: UtcDatetime | None = None
    end_time: UtcDatetime | None = None
    task_id: BodyId | None = None

    @field_validator("title", "start_time", "end_time")
    @classmethod
    def not_null(cls, v):
        if v is None:
            raise ValueError("cannot be null")
        return v
