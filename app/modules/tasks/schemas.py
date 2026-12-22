from datetime import datetime
from decimal import Decimal
from typing import Annotated, Literal

from pydantic import (
    BaseModel,
    BeforeValidator,
    ConfigDict,
    Field,
    StringConstraints,
    field_validator,
    model_validator,
)

from app.core.database import INT_MAX
from app.core.limits import Description
from app.modules.projects.schemas import ProjectId
from app.modules.tasks.models import TaskStatus
from app.schemas.common import BodyId, NotSent, UtcDatetime


def _blank_to_none(value):
    if isinstance(value, str) and not value.strip():
        return None
    return value


Minutes = Annotated[int, Field(gt=0, le=INT_MAX)]
Position = Annotated[Decimal, Field(max_digits=20, decimal_places=10)]
Priority = Annotated[int, Field(ge=1, le=5)]
TITLE_MAX = 200  # tasks.title is String(200)
CATEGORY_MAX = 50  # tasks.category is String(50)
Title = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=TITLE_MAX)]
Category = Annotated[
    str, StringConstraints(strip_whitespace=True, min_length=1, max_length=CATEGORY_MAX)
]
# "" or only spaces means "no category": forms send that when the field is cleared.
OptionalCategory = Annotated[Category | None, BeforeValidator(_blank_to_none)]


def _check_range(start_at: datetime | None, due_at: datetime | None) -> None:
    if start_at is not None and due_at is not None and start_at > due_at:
        raise ValueError("start_at must not be after due_at")


class TaskCreate(BaseModel):
    title: Title
    description: Description | None = None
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
    title: Title | NotSent = None
    description: Description | None = None
    start_at: UtcDatetime | None = None
    due_at: UtcDatetime | None = None
    estimated_duration: Minutes | None = None
    position: Position | NotSent = None
    priority: Priority | NotSent = None
    status: TaskStatus | NotSent = None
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
    "position",
    "-position",
    "due_at",
    "-due_at",
    "priority",
    "-priority",
    "created_at",
    "-created_at",
    "updated_at",
    "-updated_at",
    "title",
    "-title",
]


# The most tasks GET /tasks returns at once, and its page without a limit.
TASKS_PAGE_MAX = 500


class TaskListQuery(BaseModel):
    """Query parameters of GET /tasks. List filters (status, priority) match any
    of the given values; due_from is inclusive, due_to exclusive; a blank
    category means no category filter. Without limit one page of
    TASKS_PAGE_MAX tasks is returned (#329): X-Total-Count says how many
    match, offset reaches the rest. Unknown parameters are ignored, like everywhere else in the API
    (cache-busters such as ?_=123 must not break the request)."""

    status: list[TaskStatus] | None = None
    priority: list[Priority] | None = None
    project_id: ProjectId | None = None
    category: OptionalCategory = None
    due_from: UtcDatetime | None = None
    due_to: UtcDatetime | None = None
    sort: TaskSort = "position"
    limit: int = Field(default=TASKS_PAGE_MAX, ge=1, le=TASKS_PAGE_MAX)
    offset: int = Field(default=0, ge=0, le=INT_MAX)  # beyond it pages are empty

    @model_validator(mode="after")
    def from_before_to(self):
        if self.due_from is not None and self.due_to is not None and self.due_from > self.due_to:
            raise ValueError("due_from must not be after due_to")
        return self


class AttachmentRead(BaseModel):
    """A file attached to a task; its bytes come from .../download."""

    model_config = ConfigDict(from_attributes=True)

    id: int
    task_id: int
    filename: str
    content_type: str
    size: int
    created_at: datetime
