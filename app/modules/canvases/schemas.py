"""Canvas API schemas (#215, docs/canvas/spec.md section 9).

Items come in a union discriminated by `kind`: it has only the kinds the API
takes at this stage (task cards and, from #218, sections; from #219 a
section may belong to a project), so any other kind
is a 422 while the database already knows all six (spec 8.3). Stage C adds
notes, text, shapes and drawings as new members.

Every item may lie in a section: its parent is given by `parent_client_id`
(also a section created in the same batch) or `parent_id`, and null takes it
out. The service checks that the parent is a section and how deep sections
nest (spec 6.3)."""

import json
import uuid
from datetime import datetime
from typing import Annotated, Any, Literal

from pydantic import (
    AfterValidator,
    BaseModel,
    ConfigDict,
    Field,
    StringConstraints,
    field_validator,
    model_validator,
)

from app.core.database import INT_MAX
from app.core.limits import Description
from app.modules.canvases.models import DATA_MAX_BYTES, NAME_MAX, CanvasItemKind
from app.modules.tasks.schemas import TaskRead
from app.schemas.common import BodyId, NotSent

# Spec 8.2 and 6.2.
CANVASES_MAX = 100  # a user's canvases
ITEMS_MAX = 2000  # items of one canvas
PREVIEW_MAX = 50  # rectangles in a canvas's preview in the list
COORD_MAX = 1_000_000
CARD_MIN_WIDTH = 200
CARD_MAX_WIDTH = 480
CARD_MIN_HEIGHT = 72
SECTION_MIN_WIDTH = 160
SECTION_MIN_HEIGHT = 96
SECTION_NAME_MAX = 100

Name = Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=NAME_MAX)]
Coordinate = Annotated[float, Field(ge=-COORD_MAX, le=COORD_MAX, allow_inf_nan=False)]
Size = Annotated[float, Field(gt=0, le=COORD_MAX, allow_inf_nan=False)]
Layer = Annotated[int, Field(ge=-INT_MAX, le=INT_MAX)]


def _small(data: dict[str, Any]) -> dict[str, Any]:
    """At most DATA_MAX_BYTES as JSON text, the limit the CHECK on the
    tables holds too. Postgres's jsonb text puts a space after every : and
    , so it is measured the same way here."""
    if len(json.dumps(data, ensure_ascii=False).encode()) > DATA_MAX_BYTES:
        raise ValueError(f"data must take at most {DATA_MAX_BYTES} bytes as JSON")
    return data


ItemData = Annotated[dict[str, Any], AfterValidator(_small)]


class CanvasCreate(BaseModel):
    name: Name
    description: Description | None = None


class CanvasUpdate(BaseModel):
    name: Name | NotSent = None
    description: Description | None = None  # null clears it

    @field_validator("name")
    @classmethod
    def not_null(cls, v):
        if v is None:
            raise ValueError("cannot be null")
        return v


class PreviewRect(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    kind: CanvasItemKind
    x: float
    y: float
    width: float
    height: float


class CanvasRead(BaseModel):
    """A canvas as the list shows it: items_count and a preview of where its
    items lie (at most PREVIEW_MAX, the lowest layers first)."""

    model_config = ConfigDict(from_attributes=True)

    id: int
    name: str
    description: str | None
    created_at: datetime
    updated_at: datetime
    items_count: int
    preview: list[PreviewRect]


class CanvasInfo(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    name: str
    description: str | None
    created_at: datetime
    updated_at: datetime


class CanvasItemRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    client_id: uuid.UUID
    kind: CanvasItemKind
    task_id: int | None
    project_id: int | None
    parent_id: int | None
    x: float
    y: float
    width: float
    height: float
    z: int
    data: dict[str, Any]
    created_at: datetime
    updated_at: datetime


class CanvasConnectorRead(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    client_id: uuid.UUID
    source_id: int
    target_id: int
    data: dict[str, Any]


class CanvasDetail(BaseModel):
    """GET /canvases/{id}: everything the editor draws. tasks holds the task
    of every card; projects come from the client's own list (spec 9)."""

    model_config = ConfigDict(from_attributes=True)

    canvas: CanvasInfo
    items: list[CanvasItemRead]
    connectors: list[CanvasConnectorRead]
    tasks: list[TaskRead]


class TaskCardData(BaseModel):
    """What a task card keeps besides its place: nothing yet. The task's own
    fields come from the task."""

    model_config = ConfigDict(extra="forbid")


class SectionData(BaseModel):
    """What a section keeps: its name and whether it is collapsed to its
    header (spec 6.3). A project section (#219) keeps its project's name
    here, which the server sets and keeps up to date, so the section still
    has a name once the project is deleted."""

    model_config = ConfigDict(extra="forbid")

    name: Annotated[
        str, StringConstraints(strip_whitespace=True, min_length=1, max_length=SECTION_NAME_MAX)
    ]
    collapsed: bool = False


class _Parent(BaseModel):
    """The section an item lies in, given once: by the section's client_id
    (also one created in the same batch) or by its id; null for none. A
    field left out of an update keeps the parent."""

    model_config = ConfigDict(extra="forbid")

    parent_id: BodyId | None = None
    parent_client_id: uuid.UUID | None = None

    @model_validator(mode="after")
    def one_parent(self):
        if {"parent_id", "parent_client_id"} <= self.model_fields_set:
            raise ValueError("give parent_id or parent_client_id, not both")
        return self

    def parent_given(self) -> bool:
        return bool({"parent_id", "parent_client_id"} & self.model_fields_set)


class TaskItemCreate(_Parent):
    # A field of a later stage (project_id) is a 422, not ignored.

    kind: Literal[CanvasItemKind.TASK]
    client_id: uuid.UUID
    task_id: BodyId
    x: Coordinate
    y: Coordinate
    width: Annotated[float, Field(ge=CARD_MIN_WIDTH, le=CARD_MAX_WIDTH, allow_inf_nan=False)]
    height: Annotated[float, Field(ge=CARD_MIN_HEIGHT, le=COORD_MAX, allow_inf_nan=False)]
    z: Layer = 0
    data: TaskCardData = Field(default_factory=TaskCardData)


class SectionItemCreate(_Parent):
    """A section (#218); with project_id, a project section (#219, spec
    6.5) of one of the user's projects, archived ones too. Its data.name is
    the project's name whatever the client sends. The project of a section
    never changes: an update has no project_id."""

    kind: Literal[CanvasItemKind.SECTION]
    client_id: uuid.UUID
    project_id: BodyId | None = None
    x: Coordinate
    y: Coordinate
    width: Annotated[float, Field(ge=SECTION_MIN_WIDTH, le=COORD_MAX, allow_inf_nan=False)]
    height: Annotated[float, Field(ge=SECTION_MIN_HEIGHT, le=COORD_MAX, allow_inf_nan=False)]
    z: Layer = 0
    data: SectionData


# Each stage adds its kinds here.
ItemCreate = Annotated[TaskItemCreate | SectionItemCreate, Field(discriminator="kind")]


class ItemUpdate(_Parent):
    """Fields of one item to change; those left out stay. Whether a value
    fits the item's kind (a card's width, a section's data) is checked
    against the item. The kind, the task and the client_id of an item never
    change. A section's data is replaced whole."""

    id: BodyId
    x: Coordinate | NotSent = None
    y: Coordinate | NotSent = None
    width: Size | NotSent = None
    height: Size | NotSent = None
    z: Layer | NotSent = None
    data: ItemData | NotSent = None

    @field_validator("x", "y", "width", "height", "z", "data")
    @classmethod
    def not_null(cls, v):
        if v is None:
            raise ValueError("cannot be null")
        return v


def _unique(values: list, what: str) -> None:
    if len(set(values)) != len(values):
        raise ValueError(f"each {what} may appear once in a batch")


class ItemChanges(BaseModel):
    create: list[ItemCreate] = Field(default_factory=list, max_length=ITEMS_MAX)
    update: list[ItemUpdate] = Field(default_factory=list, max_length=ITEMS_MAX)
    delete: list[BodyId] = Field(default_factory=list, max_length=ITEMS_MAX)

    @model_validator(mode="after")
    def once_each(self):
        _unique([i.client_id for i in self.create], "client_id")
        _unique([i.id for i in self.update], "updated id")
        return self


class CanvasChanges(BaseModel):
    """Body of POST /canvases/{id}/changes: applied all or nothing, deletes
    first, then creates, then updates. Connectors get a field of their own
    in stage B."""

    items: ItemChanges = Field(default_factory=ItemChanges)


class CanvasChangesResult(BaseModel):
    """items: every created, repeated or updated item as saved. ids: the
    client_id of each created or repeated item and its id. skipped: ids of
    updates whose item is no longer on the canvas (the client drops them)."""

    model_config = ConfigDict(from_attributes=True)

    items: list[CanvasItemRead]
    ids: dict[uuid.UUID, int]
    skipped: list[int]
