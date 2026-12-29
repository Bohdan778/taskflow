"""ai_usage_log

For #37: one row per question to the assistant, with whose key answered,
the model, tokens and estimated cost, and no text of the question or the
answer. The limits of the server's free key count these rows. A new table,
no data to carry over. Downgrading drops it, and the record with it.

Revision ID: a7c9e1b3d5f8
Revises: c3e5a7b9d1f2
Create Date: 2026-12-29 21:00:00

"""

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "a7c9e1b3d5f8"
down_revision: Union[str, Sequence[str], None] = "c3e5a7b9d1f2"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        "ai_usage_log",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("user_id", sa.Integer(), nullable=False),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.Column("finished_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("own_key", sa.Boolean(), nullable=False),
        sa.Column("provider", sa.String(length=32), nullable=False),
        sa.Column("model", sa.String(length=128), nullable=False),
        sa.Column("input_tokens", sa.Integer(), server_default="0", nullable=False),
        sa.Column("output_tokens", sa.Integer(), server_default="0", nullable=False),
        sa.Column("estimated_cost", sa.Numeric(precision=14, scale=6), nullable=False),
        sa.Column("cost_unit", sa.String(length=8), nullable=False),
        sa.Column("outcome", sa.String(length=16), nullable=True),
        sa.CheckConstraint(
            "input_tokens >= 0 AND output_tokens >= 0", name="ck_ai_usage_log_tokens"
        ),
        sa.CheckConstraint("estimated_cost >= 0", name="ck_ai_usage_log_cost"),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index("ix_ai_usage_log_created_at", "ai_usage_log", ["created_at"])
    op.create_index("ix_ai_usage_log_user_id_created_at", "ai_usage_log", ["user_id", "created_at"])


def downgrade() -> None:
    op.drop_table("ai_usage_log")
