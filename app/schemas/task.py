from datetime import UTC, datetime
from decimal import Decimal
from typing import Annotated, Literal

from pydantic import (
    AfterValidator,
    AwareDatetime,
    BaseModel,
    BeforeValidator,
    ConfigDict,
    Field,
    StringConstraints,
    field_validator,
    model_validator,
)

from app.models import TaskStatus
from app.schemas.common import BodyId
from app.schemas.project import ProjectId


def _to_utc(value: datetime) -> datetime:
    try:
        return value.astimezone(UTC)
    except OverflowError:  # e.g. 0001-01-01T00:00+01:00 is before year 1 in UTC
        raise ValueError("datetime is out of range") from None


def _blank_to_none(value):
    if isinstance(value, str) and not value.strip():
        return None
    return value


# Postgres INTEGER is 32-bit: larger values would crash the query.
INT_MAX = 2**31 - 1
# Timezone-aware input only (naive values are rejected), normalized to UTC.
UtcDatetime = Annotated[AwareDatetime, AfterValidator(_to_utc)]
Minutes = Annotated[int, Field(gt=0, le=INT_MAX)]
Position = Annotated[Decimal, Field(max_digits=20, decimal_places=10)]
Priority = Annotated[int, Field(ge=1, le=5)]
TITLE_MAX = 200  # tasks.title is String(200)
CATEGORY_MAX = 50  # tasks.category is String(50)
Title = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=TITLE_MAX)
]
Category = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=CATEGORY_MAX)
]
# "" or only spaces means "no category": forms send that when the field is cleared.
OptionalCategory = Annotated[Category | None, BeforeValidator(_blank_to_none)]
TASK_ID_MAX = INT_MAX  # larger ids can never exist


def _check_range(start_at: datetime | None, due_at: datetime | None) -> None:
    if start_at is not None and due_at is not None and start_at > due_at:
        raise ValueError("start_at must not be after due_at")


class TaskCreate(BaseModel):
    title: Title
    description: str | None = None
    start_at: UtcDatetime | None = None
    due_at: UtcDatetime | None = None
    estimated_duration: Minutes | None = None
    position: Position | None = None  # default: end of the user's list
    priority: Priority = 3
    category: OptionalCategory = None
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
    title: Title | None = None
    description: str | None = None
    start_at: UtcDatetime | None = None
    due_at: UtcDatetime | None = None
    estimated_duration: Minutes | None = None
    position: Position | None = None
    priority: Priority | None = None
    status: TaskStatus | None = None
    category: OptionalCategory = None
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


class TaskStatusUpdate(BaseModel):
    """Body of PATCH /tasks/{id}/status: move a card to another Kanban column."""

    status: TaskStatus


class TaskReorder(BaseModel):
    """Body of PATCH /tasks/reorder: put task_id into the status column right
    below after_id, or at the top of the column when after_id is null."""

    task_id: BodyId
    status: TaskStatus
    after_id: BodyId | None = None

    @model_validator(mode="after")
    def not_after_itself(self):
        if self.after_id == self.task_id:
            raise ValueError("after_id must differ from task_id")
        return self


# "-" prefix sorts descending; tasks without due_at always go last.
TaskSort = Literal[
    "position", "-position",
    "due_at", "-due_at",
    "priority", "-priority",
    "created_at", "-created_at",
    "updated_at", "-updated_at",
    "title", "-title",
]


class TaskListQuery(BaseModel):
    """Query parameters of GET /tasks. List filters (status, priority) match any
    of the given values; due_from is inclusive, due_to exclusive; a blank
    category means no category filter. Without limit every matching task is
    returned. Unknown parameters are ignored, like everywhere else in the API
    (cache-busters such as ?_=123 must not break the request)."""

    status: list[TaskStatus] | None = None
    priority: list[Priority] | None = None
    project_id: ProjectId | None = None
    category: OptionalCategory = None
    due_from: UtcDatetime | None = None
    due_to: UtcDatetime | None = None
    sort: TaskSort = "position"
    limit: int | None = Field(default=None, ge=1, le=500)
    offset: int = Field(default=0, ge=0, le=TASK_ID_MAX)  # beyond it pages are empty

    @model_validator(mode="after")
    def from_before_to(self):
        if (
            self.due_from is not None
            and self.due_to is not None
            and self.due_from > self.due_to
        ):
            raise ValueError("due_from must not be after due_to")
        return self
