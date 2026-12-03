from datetime import UTC, datetime
from decimal import Decimal
from typing import Annotated

from pydantic import (
    AfterValidator,
    AwareDatetime,
    BaseModel,
    ConfigDict,
    Field,
    field_validator,
    model_validator,
)

from app.models import TaskStatus
from app.schemas.project import ProjectId


def _to_utc(value: datetime) -> datetime:
    return value.astimezone(UTC)


# Timezone-aware input only (naive values are rejected), normalized to UTC.
UtcDatetime = Annotated[AwareDatetime, AfterValidator(_to_utc)]
Minutes = Annotated[int, Field(gt=0)]
Position = Annotated[Decimal, Field(max_digits=20, decimal_places=10)]


def _check_range(start_at: datetime | None, due_at: datetime | None) -> None:
    if start_at is not None and due_at is not None and start_at > due_at:
        raise ValueError("start_at must not be after due_at")


class TaskCreate(BaseModel):
    title: str
    description: str | None = None
    start_at: UtcDatetime | None = None
    due_at: UtcDatetime | None = None
    estimated_duration: Minutes | None = None
    position: Position | None = None  # default: end of the user's list
    priority: int = Field(default=3, ge=1, le=5)
    category: str | None = None
    project_id: ProjectId | None = None

    @model_validator(mode="after")
    def start_not_after_due(self):
        _check_range(self.start_at, self.due_at)
        return self


class TaskRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    title: str
    description: str | None
    start_at: datetime | None
    due_at: datetime | None
    estimated_duration: int | None
    position: Decimal
    priority: int
    status: TaskStatus
    created_at: datetime
    updated_at: datetime
    completed_at: datetime | None
    category: str | None = None
    project_id: int | None = None


class TaskUpdate(BaseModel):
    title: str | None = None
    description: str | None = None
    start_at: UtcDatetime | None = None
    due_at: UtcDatetime | None = None
    estimated_duration: Minutes | None = None
    position: Position | None = None
    priority: int | None = Field(default=None, ge=1, le=5)
    status: TaskStatus | None = None
    category: str | None = None
    project_id: ProjectId | None = None  # null detaches the task from its project

    @field_validator("title", "priority", "status", "position")
    @classmethod
    def not_null(cls, v):
        if v is None:
            raise ValueError("cannot be null")
        return v

    @model_validator(mode="after")
    def start_not_after_due(self):
        _check_range(self.start_at, self.due_at)
        return self
