"""Canvas tables (#215, docs/canvas/spec.md section 8).

A canvas has no tasks of its own: a task card (an item of kind task) points
at a Task and keeps only where the card lies on the canvas. Deleting the task
deletes its cards on every canvas (CASCADE); deleting a canvas deletes its
items and connectors, never the tasks."""

import enum
import uuid
from datetime import datetime
from typing import Any

from sqlalchemy import (
    CheckConstraint,
    DateTime,
    Double,
    Enum,
    ForeignKey,
    String,
    Text,
    UniqueConstraint,
    Uuid,
    func,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from app.core.database import Base
from app.core.limits import description_check

# Bytes of an item's or connector's data as JSON text (spec 8.2): the API
# refuses more, and a CHECK holds the same limit for writes that skip it.
DATA_MAX_BYTES = 64 * 1024
NAME_MAX = 100

# Constraint names the service recognizes in database errors.
UNIQUE_TASK = "uq_canvas_items_canvas_id_task_id"
UNIQUE_ITEM_CLIENT_ID = "uq_canvas_items_canvas_id_client_id"
UNIQUE_CONNECTOR_CLIENT_ID = "uq_canvas_connectors_canvas_id_client_id"
ITEM_DATA_SIZE = "ck_canvas_items_data_size"


class CanvasItemKind(enum.StrEnum):
    """Every kind the spec plans, created at once (spec 8.3): a value added
    by a later migration could not be used in the same Alembic run, nor
    dropped in a downgrade. The API takes only the kinds of the current
    stage (schemas.ItemCreate)."""

    TASK = "task"
    SECTION = "section"
    NOTE = "note"
    TEXT = "text"
    SHAPE = "shape"
    DRAWING = "drawing"


def _data_size_check(table: str) -> CheckConstraint:
    return CheckConstraint(
        f"octet_length(data::text) <= {DATA_MAX_BYTES}", name=f"ck_{table}_data_size"
    )


class Canvas(Base):
    __tablename__ = "canvases"
    __table_args__ = (
        description_check("canvases"),
        CheckConstraint("btrim(name) <> ''", name="ck_canvases_name_not_blank"),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    name: Mapped[str] = mapped_column(String(NAME_MAX))
    description: Mapped[str | None] = mapped_column(Text, default=None)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    # The database clock, like server_default (#65): a flush expires it, so
    # refresh before reading it. A batch of item changes sets it too: the
    # list shows the canvases last worked on first.
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now()
    )


class CanvasItem(Base):
    __tablename__ = "canvas_items"
    __table_args__ = (
        UniqueConstraint("canvas_id", "client_id", name=UNIQUE_ITEM_CLIENT_ID),
        # A task is on a canvas at most once (NULLs, items of other kinds, do
        # not collide).
        UniqueConstraint("canvas_id", "task_id", name=UNIQUE_TASK),
        CheckConstraint("(kind = 'task') = (task_id IS NOT NULL)", name="ck_canvas_items_task_id"),
        CheckConstraint(
            "project_id IS NULL OR kind = 'section'", name="ck_canvas_items_project_id"
        ),
        _data_size_check("canvas_items"),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    # No index of its own: UNIQUE (canvas_id, client_id) starts with it.
    canvas_id: Mapped[int] = mapped_column(ForeignKey("canvases.id", ondelete="CASCADE"))
    kind: Mapped[CanvasItemKind] = mapped_column(
        Enum(
            CanvasItemKind,
            name="canvas_item_kind",
            values_callable=lambda e: [m.value for m in e],
        )
    )
    # Indexed for the cascade: deleting a task finds its cards on every canvas.
    task_id: Mapped[int | None] = mapped_column(
        ForeignKey("tasks.id", ondelete="CASCADE"), index=True, default=None
    )
    # A project section (stage B); a deleted project leaves a plain section.
    project_id: Mapped[int | None] = mapped_column(
        ForeignKey("projects.id", ondelete="SET NULL"), index=True, default=None
    )
    # The client's id of the item: a repeated batch finds it instead of
    # creating it again.
    client_id: Mapped[uuid.UUID] = mapped_column(Uuid)
    # The section the item lies in (stage B).
    parent_id: Mapped[int | None] = mapped_column(
        ForeignKey("canvas_items.id", ondelete="SET NULL"), index=True, default=None
    )
    x: Mapped[float] = mapped_column(Double)
    y: Mapped[float] = mapped_column(Double)
    width: Mapped[float] = mapped_column(Double)
    height: Mapped[float] = mapped_column(Double)
    z: Mapped[int] = mapped_column(default=0)
    data: Mapped[dict[str, Any]] = mapped_column(JSONB, default=dict)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now()
    )


class CanvasConnector(Base):
    """A line between two items of one canvas (stage B4, #221): only drawn,
    it does not change the tasks. Its data is schemas.ConnectorData."""

    __tablename__ = "canvas_connectors"
    __table_args__ = (
        UniqueConstraint("canvas_id", "client_id", name=UNIQUE_CONNECTOR_CLIENT_ID),
        CheckConstraint("source_id <> target_id", name="ck_canvas_connectors_two_ends"),
        _data_size_check("canvas_connectors"),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    canvas_id: Mapped[int] = mapped_column(ForeignKey("canvases.id", ondelete="CASCADE"))
    client_id: Mapped[uuid.UUID] = mapped_column(Uuid)
    source_id: Mapped[int] = mapped_column(
        ForeignKey("canvas_items.id", ondelete="CASCADE"), index=True
    )
    target_id: Mapped[int] = mapped_column(
        ForeignKey("canvas_items.id", ondelete="CASCADE"), index=True
    )
    data: Mapped[dict[str, Any]] = mapped_column(JSONB, default=dict)
