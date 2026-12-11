"""calendar_sync_jobs: events waiting to be copied to Google Calendar

For the one-way sync (#39): one row per event created, changed or deleted
since the last sync, written in the same transaction as the event. A new
table, no data to carry over: events made before the user connects are sent
when they connect.

Revision ID: a4c6e8f0b2d4
Revises: d8f0b2c4e6a3
Create Date: 2026-12-12 12:00:00.000000

"""

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "a4c6e8f0b2d4"
down_revision: Union[str, Sequence[str], None] = "d8f0b2c4e6a3"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        "calendar_sync_jobs",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("user_id", sa.Integer(), nullable=False),
        sa.Column("event_id", sa.Integer(), nullable=False),
        sa.Column("external_event_id", sa.String(length=255), nullable=True),
        sa.Column("version", sa.Integer(), server_default=sa.text("1"), nullable=False),
        sa.Column("attempts", sa.Integer(), server_default=sa.text("0"), nullable=False),
        sa.Column(
            "next_attempt_at",
            sa.DateTime(timezone=True),
            server_default=sa.func.now(),
            nullable=False,
        ),
        sa.Column("claimed_until", sa.DateTime(timezone=True), nullable=True),
        sa.Column("last_error", sa.Text(), nullable=True),
        sa.CheckConstraint("attempts >= 0", name="ck_calendar_sync_jobs_attempts"),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("event_id", name="uq_calendar_sync_jobs_event_id"),
    )
    op.create_index(
        "ix_calendar_sync_jobs_next_attempt_at", "calendar_sync_jobs", ["next_attempt_at"]
    )
    op.create_index("ix_calendar_sync_jobs_user_id", "calendar_sync_jobs", ["user_id"])


def downgrade() -> None:
    op.drop_index("ix_calendar_sync_jobs_user_id", table_name="calendar_sync_jobs")
    op.drop_index("ix_calendar_sync_jobs_next_attempt_at", table_name="calendar_sync_jobs")
    op.drop_table("calendar_sync_jobs")
