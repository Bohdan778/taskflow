"""habits: target, and the count of marks of a day

For #263: a habit's day counts as done once the day's count reaches the
habit's target. Existing habits get target 1 and existing marks count 1, so
every habit and streak stays as it was. NOT NULL in three steps (nullable,
backfill, NOT NULL), as for every table with data; the default of 1 then
stays for rows inserted without the column.

Downgrade: before #263 any mark was a day done, so a day still short of its
target is deleted first; it would otherwise come back as done. Days that
reached the target stay as one mark each.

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
    # 1. add nullable, 2. backfill, 3. NOT NULL
    op.add_column("habits", sa.Column("target", sa.SmallInteger(), nullable=True))
    op.add_column("habit_logs", sa.Column("count", sa.SmallInteger(), nullable=True))
    op.execute("UPDATE habits SET target = 1")
    op.execute("UPDATE habit_logs SET count = 1")
    op.alter_column("habits", "target", nullable=False, server_default="1")
    op.alter_column("habit_logs", "count", nullable=False, server_default="1")
    op.create_check_constraint("ck_habits_target", "habits", "target BETWEEN 1 AND 100")
    op.create_check_constraint("ck_habit_logs_count", "habit_logs", "count >= 1")


def downgrade() -> None:
    op.execute(
        "DELETE FROM habit_logs l USING habits h "
        "WHERE l.habit_id = h.id AND l.count < h.target"
    )
    op.drop_constraint("ck_habit_logs_count", "habit_logs", type_="check")
    op.drop_constraint("ck_habits_target", "habits", type_="check")
    op.drop_column("habit_logs", "count")
    op.drop_column("habits", "target")
