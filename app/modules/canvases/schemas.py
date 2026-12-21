"""Canvas API schemas (#215, docs/canvas/spec.md section 9).

Items come in a union discriminated by `kind`: it has only the kinds the API
takes at this stage (task cards and, from #218, sections; from #219 a
section may belong to a project; from #222 notes and text; from #223
shapes; from #224 drawings), so any other kind is a 422 while the database
already knows them all (spec 8.3).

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
    StrictBool,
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
CONNECTORS_MAX = 2000  # connectors of one canvas
CONNECTOR_LABEL_MAX = 100
PREVIEW_MAX = 50  # rectangles in a canvas's preview in the list
COORD_MAX = 1_000_000
CARD_MIN_WIDTH = 200
CARD_MAX_WIDTH = 480
CARD_MIN_HEIGHT = 72
SECTION_MIN_WIDTH = 160
SECTION_MIN_HEIGHT = 96
SECTION_NAME_MAX = 100
# Notes and text (#222, spec 6.6 and 8.2): a note grows with its text up to
# 480 wide; the smallest sizes only keep an item from vanishing.
ITEM_TEXT_MAX = 2000
NOTE_MIN_SIZE = 40
NOTE_MAX_WIDTH = 480
# Shapes (#223): the user sets their size; under 24 one can't be picked up.
SHAPE_MIN_SIZE = 24
# Drawings (#224, spec 8.2): a stroke keeps at most 2000 points after the
# client simplifies it, relative to the item's x and y, one decimal each.
DRAWING_POINTS_MAX = 2000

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


# The palette of notes and text by name (spec 6.6): the frontend gives each
# its light and dark shade, so the dark theme never shows the light one's hex.
ItemColor = Literal["yellow", "orange", "red", "pink", "violet", "blue", "green", "gray"]
ItemText = Annotated[str, StringConstraints(max_length=ITEM_TEXT_MAX)]


class NoteData(BaseModel):
    """A note (#222, spec 6.6): plain text of up to 2000 characters, line
    breaks and spaces kept as typed (it may be empty), on one of the
    palette's colors, yellow by default."""

    model_config = ConfigDict(extra="forbid")

    text: ItemText = ""
    color: ItemColor = "yellow"


class TextData(BaseModel):
    """A text on the canvas (#222, spec 6.6): a caption without a
    background, in size S, M, L or XL, bold or not, in the text's own color
    (default) or one of the palette's."""

    model_config = ConfigDict(extra="forbid")

    text: ItemText = ""
    size: Literal["s", "m", "l", "xl"] = "m"
    bold: StrictBool = False
    color: Literal["default"] | ItemColor = "default"


class ShapeData(BaseModel):
    """A shape (#223, spec 6.6): a rectangle, a rounded rectangle, an
    ellipse or a diamond, filled with one of the palette's colors (blue by
    default) or none, with a border in the text's own color (default), one
    of the palette's or none, and text inside of up to 2000 characters."""

    model_config = ConfigDict(extra="forbid")

    shape: Literal["rectangle", "rounded", "ellipse", "diamond"] = "rectangle"
    fill: Literal["none"] | ItemColor = "blue"
    border: Literal["none", "default"] | ItemColor = "default"
    text: ItemText = ""


# Half a step of one decimal: how far rounding can move a point.
POINT_ROUNDING = 0.05


def _one_decimal(v: float) -> float:
    """A point's coordinate as kept: one decimal (spec 8.2), which keeps a
    stroke of 2000 points well under the 64 KB of an item's data. A value
    that rounds to 0 is 0, never -0.0."""
    return max(round(v, 1), 0.0)


PointCoordinate = Annotated[
    float,
    Field(ge=-POINT_ROUNDING, le=COORD_MAX, allow_inf_nan=False),
    AfterValidator(_one_decimal),
]
# [x, y]: a list, not a tuple, so the data reads back as it was saved.
Point = Annotated[list[PointCoordinate], Field(min_length=2, max_length=2)]


class DrawingData(BaseModel):
    """A pencil stroke (#224, spec 6.6): a polyline of 2 to 2000 points
    (a dot is the same point twice), each [x, y] from the item's x and y, so
    it lies within the item's width and height; a thickness (s, m, l) and
    the text's own color (default) or one of the palette's."""

    model_config = ConfigDict(extra="forbid")

    points: Annotated[
        list[Point],
        Field(min_length=2, max_length=DRAWING_POINTS_MAX),
    ]
    size: Literal["s", "m", "l"] = "m"
    color: Literal["default"] | ItemColor = "default"

    def fits(self, width: float, height: float) -> bool:
        """Whether every point lies within a box of this size, as sent: a
        point on the edge that rounding moved out by less than half a step
        still counts as in."""
        return all(
            x <= width + POINT_ROUNDING and y <= height + POINT_ROUNDING for x, y in self.points
        )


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


class NoteItemCreate(_Parent):
    """A note (#222). It has no task or project; in a project section it
    changes nothing (spec 6.5)."""

    kind: Literal[CanvasItemKind.NOTE]
    client_id: uuid.UUID
    x: Coordinate
    y: Coordinate
    width: Annotated[float, Field(ge=NOTE_MIN_SIZE, le=NOTE_MAX_WIDTH, allow_inf_nan=False)]
    height: Annotated[float, Field(ge=NOTE_MIN_SIZE, le=COORD_MAX, allow_inf_nan=False)]
    z: Layer = 0
    data: NoteData = Field(default_factory=NoteData)


class TextItemCreate(_Parent):
    """A text (#222): as big as its words, so any positive size."""

    kind: Literal[CanvasItemKind.TEXT]
    client_id: uuid.UUID
    x: Coordinate
    y: Coordinate
    width: Size
    height: Size
    z: Layer = 0
    data: TextData = Field(default_factory=TextData)


ShapeSize = Annotated[float, Field(ge=SHAPE_MIN_SIZE, le=COORD_MAX, allow_inf_nan=False)]


class ShapeItemCreate(_Parent):
    """A shape (#223), as big as the user drew it. Like a note, it has no
    task or project, and a project section it lies in changes nothing."""

    kind: Literal[CanvasItemKind.SHAPE]
    client_id: uuid.UUID
    x: Coordinate
    y: Coordinate
    width: ShapeSize
    height: ShapeSize
    z: Layer = 0
    data: ShapeData = Field(default_factory=ShapeData)


class DrawingItemCreate(_Parent):
    """A drawing (#224): one stroke, its box around its points. Like a
    shape, it has no task or project and holds nothing."""

    kind: Literal[CanvasItemKind.DRAWING]
    client_id: uuid.UUID
    x: Coordinate
    y: Coordinate
    width: Size
    height: Size
    z: Layer = 0
    data: DrawingData

    @model_validator(mode="after")
    def points_inside(self):
        if not self.data.fits(self.width, self.height):
            raise ValueError("every point of a drawing lies within its width and height")
        return self


# Each stage adds its kinds here.
ItemCreate = Annotated[
    TaskItemCreate
    | SectionItemCreate
    | NoteItemCreate
    | TextItemCreate
    | ShapeItemCreate
    | DrawingItemCreate,
    Field(discriminator="kind"),
]


class ItemUpdate(_Parent):
    """Fields of one item to change; those left out stay. Whether a value
    fits the item's kind (a card's width, a section's or a note's data) is
    checked against the item. The kind, the task and the client_id of an
    item never change. Data is replaced whole: what it leaves out takes its
    default."""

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


ConnectorColor = Literal[
    "default", "blue", "green", "amber", "red", "violet", "pink", "teal", "slate"
]
Side = Literal["top", "right", "bottom", "left"]


class ConnectorData(BaseModel):
    """How a connector is drawn (#221, spec 6.7). The color is a name, not
    a hex, so the dark theme shows its own shade of it (spec 6.6). The sides
    say where the line meets its items (null: wherever is nearest)."""

    model_config = ConfigDict(extra="forbid")

    arrows: Literal["end", "both", "none"] = "end"
    line: Literal["solid", "dashed"] = "solid"
    color: ConnectorColor = "default"
    label: Annotated[
        str, StringConstraints(strip_whitespace=True, max_length=CONNECTOR_LABEL_MAX)
    ] = ""
    source_side: Side | None = None
    target_side: Side | None = None


class ConnectorCreate(BaseModel):
    """A line from one item of the canvas to another (#221). Each end is
    given once: by the item's id or by its client_id (also an item created
    in the same batch). An end that is not an item of this canvas drops the
    line (dropped_connectors), as a stale parent does for an item."""

    model_config = ConfigDict(extra="forbid")

    client_id: uuid.UUID
    source_id: BodyId | None = None
    source_client_id: uuid.UUID | None = None
    target_id: BodyId | None = None
    target_client_id: uuid.UUID | None = None
    data: ConnectorData = Field(default_factory=ConnectorData)

    @model_validator(mode="after")
    def one_of_each_end(self):
        for end in ("source", "target"):
            given = [
                v
                for v in (getattr(self, f"{end}_id"), getattr(self, f"{end}_client_id"))
                if v is not None
            ]
            if len(given) != 1:
                raise ValueError(f"give {end}_id or {end}_client_id, one of them")
        return self


class ConnectorUpdate(BaseModel):
    """A connector's new data, replaced whole; its ends never change."""

    model_config = ConfigDict(extra="forbid")

    id: BodyId
    data: ConnectorData


class ConnectorChanges(BaseModel):
    create: list[ConnectorCreate] = Field(default_factory=list, max_length=CONNECTORS_MAX)
    update: list[ConnectorUpdate] = Field(default_factory=list, max_length=CONNECTORS_MAX)
    delete: list[BodyId] = Field(default_factory=list, max_length=CONNECTORS_MAX)

    @model_validator(mode="after")
    def once_each(self):
        _unique([c.client_id for c in self.create], "connector client_id")
        _unique([c.id for c in self.update], "updated connector id")
        return self


class CanvasChanges(BaseModel):
    """Body of POST /canvases/{id}/changes: applied all or nothing. Items
    first (deletes, creates, updates), then connectors (deletes, creates,
    updates), so a line can join items created in the same batch."""

    items: ItemChanges = Field(default_factory=ItemChanges)
    connectors: ConnectorChanges = Field(default_factory=ConnectorChanges)


class CanvasChangesResult(BaseModel):
    """items: every created, repeated or updated item as saved. ids: the
    client_id of each created or repeated item and its id. skipped: ids of
    updates whose item is no longer on the canvas (the client drops them).
    The connector_ fields say the same of connectors; dropped_connectors:
    client_ids of creates not saved because an end is not an item of this
    canvas (the client drops them too)."""

    model_config = ConfigDict(from_attributes=True)

    items: list[CanvasItemRead]
    ids: dict[uuid.UUID, int]
    skipped: list[int]
    connectors: list[CanvasConnectorRead]
    connector_ids: dict[uuid.UUID, int]
    skipped_connectors: list[int]
    dropped_connectors: list[uuid.UUID]
