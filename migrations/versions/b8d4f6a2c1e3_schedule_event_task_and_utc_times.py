"""schedule_events: task_id, external_event_id, timezone-aware times

Existing start_time / end_time values were stored without a time zone; they
are read as UTC (the API never had another reference), so no event moves.
task_id is nullable (an event may exist without a task) and becomes NULL
when its task is deleted. external_event_id is for calendar sync (#38).

Revision ID: b8d4f6a2c1e3
Revises: 1aecec0dc4c2
Create Date: 2026-12-05 19:00:00.000000

"""

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "b8d4f6a2c1e3"
down_revision: Union[str, Sequence[str], None] = "1aecec0dc4c2"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

TIMES = ("start_time", "end_time")


def upgrade() -> None:
    for column in TIMES:
        op.alter_column(
            "schedule_events",
            column,
            type_=sa.DateTime(timezone=True),
            existing_type=sa.DateTime(),
            existing_nullable=False,
            postgresql_using=f"{column} AT TIME ZONE 'UTC'",
        )
    op.add_column("schedule_events", sa.Column("task_id", sa.Integer(), nullable=True))
    op.create_foreign_key(
        "schedule_events_task_id_fkey",
        "schedule_events",
        "tasks",
        ["task_id"],
        ["id"],
        ondelete="SET NULL",
    )
    op.create_index(
        op.f("ix_schedule_events_task_id"), "schedule_events", ["task_id"], unique=False
    )
    op.add_column(
        "schedule_events",
        sa.Column("external_event_id", sa.String(length=255), nullable=True),
    )


def downgrade() -> None:
    op.drop_column("schedule_events", "external_event_id")
    op.drop_index(op.f("ix_schedule_events_task_id"), table_name="schedule_events")
    op.drop_constraint("schedule_events_task_id_fkey", "schedule_events", type_="foreignkey")
    op.drop_column("schedule_events", "task_id")
    for column in TIMES:
        op.alter_column(
            "schedule_events",
            column,
            type_=sa.DateTime(),
            existing_type=sa.DateTime(timezone=True),
            existing_nullable=False,
            postgresql_using=f"{column} AT TIME ZONE 'UTC'",
        )
