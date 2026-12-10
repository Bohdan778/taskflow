"""Index tasks.due_at and schedule_events.start_time for the reminders

Every minute the reminders look for the deadlines and starts of the next
MAX_LEAD_MINUTES (#172). Without an index on these columns each run read
every task and every event; with one it reads the next day only.

A plain CREATE INDEX blocks writes to the table while it builds: at this
size that is a moment, so it is accepted. A table too big for that would
want postgresql_concurrently=True inside op.get_context().autocommit_block().

Revision ID: b5d7f9a1c3e2
Revises: a8c2e4f6b0d1
Create Date: 2026-12-10 12:00:00.000000

"""

from typing import Sequence, Union

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "b5d7f9a1c3e2"
down_revision: Union[str, Sequence[str], None] = "a8c2e4f6b0d1"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_index("ix_tasks_due_at", "tasks", ["due_at"])
    op.create_index("ix_schedule_events_start_time", "schedule_events", ["start_time"])


def downgrade() -> None:
    op.drop_index("ix_schedule_events_start_time", table_name="schedule_events")
    op.drop_index("ix_tasks_due_at", table_name="tasks")
