"""canvases, canvas_items, canvas_connectors

For #215 (Canvas, docs/canvas/spec.md section 8): three new tables, so
NOT NULL at once. The canvas_item_kind enum gets all six kinds now: a value
added by a later revision could not be used in the same Alembic run (one
transaction), nor dropped in a downgrade. The API takes only the kinds of the
current stage. Existing tables do not change.

Revision ID: c2e4a6b8d0f1
Revises: 4f087c2cad62
Create Date: 2026-12-20 12:20:20.824973

"""

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

# revision identifiers, used by Alembic.
revision: str = "c2e4a6b8d0f1"
down_revision: Union[str, Sequence[str], None] = "4f087c2cad62"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

KINDS = ("task", "section", "note", "text", "shape", "drawing")
# The values of the constants when this revision was written.
DATA_MAX_BYTES = 65536
DESCRIPTION_MAX = 5000


def _timestamps() -> list[sa.Column]:
    return [
        sa.Column(
            "created_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False
        ),
        sa.Column(
            "updated_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False
        ),
    ]


def upgrade() -> None:
    op.create_table(
        "canvases",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("user_id", sa.Integer(), nullable=False),
        sa.Column("name", sa.String(length=100), nullable=False),
        sa.Column("description", sa.Text(), nullable=True),
        *_timestamps(),
        sa.CheckConstraint("btrim(name) <> ''", name="ck_canvases_name_not_blank"),
        sa.CheckConstraint(
            f"char_length(description) <= {DESCRIPTION_MAX}", name="ck_canvases_description_length"
        ),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index(op.f("ix_canvases_user_id"), "canvases", ["user_id"], unique=False)

    op.create_table(
        "canvas_items",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("canvas_id", sa.Integer(), nullable=False),
        sa.Column("kind", sa.Enum(*KINDS, name="canvas_item_kind"), nullable=False),
        sa.Column("task_id", sa.Integer(), nullable=True),
        sa.Column("project_id", sa.Integer(), nullable=True),
        sa.Column("client_id", sa.Uuid(), nullable=False),
        sa.Column("parent_id", sa.Integer(), nullable=True),
        sa.Column("x", sa.Double(), nullable=False),
        sa.Column("y", sa.Double(), nullable=False),
        sa.Column("width", sa.Double(), nullable=False),
        sa.Column("height", sa.Double(), nullable=False),
        sa.Column("z", sa.Integer(), nullable=False),
        sa.Column("data", postgresql.JSONB(astext_type=sa.Text()), nullable=False),
        *_timestamps(),
        sa.CheckConstraint("(kind = 'task') = (task_id IS NOT NULL)", name="ck_canvas_items_task_id"),
        sa.CheckConstraint(
            "project_id IS NULL OR kind = 'section'", name="ck_canvas_items_project_id"
        ),
        sa.CheckConstraint(
            f"octet_length(data::text) <= {DATA_MAX_BYTES}", name="ck_canvas_items_data_size"
        ),
        sa.ForeignKeyConstraint(["canvas_id"], ["canvases.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["parent_id"], ["canvas_items.id"], ondelete="SET NULL"),
        sa.ForeignKeyConstraint(["project_id"], ["projects.id"], ondelete="SET NULL"),
        sa.ForeignKeyConstraint(["task_id"], ["tasks.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("canvas_id", "client_id", name="uq_canvas_items_canvas_id_client_id"),
        sa.UniqueConstraint("canvas_id", "task_id", name="uq_canvas_items_canvas_id_task_id"),
    )
    # canvas_id needs no index of its own: both unique indexes start with it.
    # The others are for deletes of a task, a project or a section.
    for column in ("parent_id", "project_id", "task_id"):
        op.create_index(op.f(f"ix_canvas_items_{column}"), "canvas_items", [column], unique=False)

    op.create_table(
        "canvas_connectors",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("canvas_id", sa.Integer(), nullable=False),
        sa.Column("client_id", sa.Uuid(), nullable=False),
        sa.Column("source_id", sa.Integer(), nullable=False),
        sa.Column("target_id", sa.Integer(), nullable=False),
        sa.Column("data", postgresql.JSONB(astext_type=sa.Text()), nullable=False),
        sa.CheckConstraint(
            f"octet_length(data::text) <= {DATA_MAX_BYTES}", name="ck_canvas_connectors_data_size"
        ),
        sa.CheckConstraint("source_id <> target_id", name="ck_canvas_connectors_two_ends"),
        sa.ForeignKeyConstraint(["canvas_id"], ["canvases.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["source_id"], ["canvas_items.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["target_id"], ["canvas_items.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint(
            "canvas_id", "client_id", name="uq_canvas_connectors_canvas_id_client_id"
        ),
    )
    for column in ("source_id", "target_id"):
        op.create_index(
            op.f(f"ix_canvas_connectors_{column}"), "canvas_connectors", [column], unique=False
        )


def downgrade() -> None:
    op.drop_table("canvas_connectors")
    op.drop_table("canvas_items")
    op.drop_table("canvases")
    sa.Enum(name="canvas_item_kind").drop(op.get_bind())
