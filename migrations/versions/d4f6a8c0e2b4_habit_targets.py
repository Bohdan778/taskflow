"""habits: target, and the count of marks of a day

For #263: a habit's day counts as done once the day's count reaches the
habit's target. Existing habits get target 1 and existing marks count 1, so
every habit and streak stays as it was. A constant server default fills the
existing rows as the columns are added.

Revision ID: d4f6a8c0e2b4
Revises: c7e1a3f5b9d2
Create Date: 2026-12-13 23:00:00.000000

"""

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "d4f6a8c0e2b4"
down_revision: Union[str, Sequence[str], None] = "c7e1a3f5b9d2"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column(
        "habits", sa.Column("target", sa.SmallInteger(), server_default="1", nullable=False)
    )
    op.add_column(
        "habit_logs", sa.Column("count", sa.SmallInteger(), server_default="1", nullable=False)
    )
    op.create_check_constraint("ck_habits_target", "habits", "target BETWEEN 1 AND 100")
    op.create_check_constraint("ck_habit_logs_count", "habit_logs", "count >= 1")


def downgrade() -> None:
    op.drop_constraint("ck_habit_logs_count", "habit_logs", type_="check")
    op.drop_constraint("ck_habits_target", "habits", type_="check")
    op.drop_column("habit_logs", "count")
    op.drop_column("habits", "target")
