"""habits: frequency, time of day, colour, icon, order, archive

For #263. Existing habits become what they were: daily, any time of day,
no colour or icon, in the order they were made (by id), not archived. The
NOT NULL columns are added nullable, filled, then made NOT NULL.

Revision ID: c7e1a3f5b9d2
Revises: b9e1d3f5a7c2
Create Date: 2026-12-13 19:00:00.000000

"""

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

# revision identifiers, used by Alembic.
revision: str = "c7e1a3f5b9d2"
down_revision: Union[str, Sequence[str], None] = "b9e1d3f5a7c2"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

FREQUENCIES = ("daily", "weekly_count", "weekdays")
TIMES_OF_DAY = ("morning", "evening", "anytime")


def _enum(name: str, values: tuple[str, ...]) -> postgresql.ENUM:
    return postgresql.ENUM(*values, name=name, create_type=False)


def upgrade() -> None:
    postgresql.ENUM(*FREQUENCIES, name="habit_frequency").create(op.get_bind())
    postgresql.ENUM(*TIMES_OF_DAY, name="habit_time_of_day").create(op.get_bind())

    op.add_column("habits", sa.Column("color", sa.String(length=16), nullable=True))
    op.add_column("habits", sa.Column("icon", sa.String(length=32), nullable=True))
    op.add_column("habits", sa.Column("frequency_value", sa.SmallInteger(), nullable=True))
    op.add_column(
        "habits", sa.Column("archived_at", sa.DateTime(timezone=True), nullable=True)
    )

    # 1. add nullable, 2. backfill, 3. NOT NULL
    op.add_column(
        "habits",
        sa.Column("frequency_type", _enum("habit_frequency", FREQUENCIES), nullable=True),
    )
    op.add_column(
        "habits",
        sa.Column("time_of_day", _enum("habit_time_of_day", TIMES_OF_DAY), nullable=True),
    )
    op.add_column("habits", sa.Column("sort_order", sa.Integer(), nullable=True))
    op.execute(
        "UPDATE habits SET frequency_type = 'daily', time_of_day = 'anytime', "
        "sort_order = ordered.place "
        "FROM (SELECT id, row_number() OVER (PARTITION BY user_id ORDER BY id) AS place "
        "FROM habits) AS ordered WHERE habits.id = ordered.id"
    )
    op.alter_column("habits", "frequency_type", nullable=False)
    op.alter_column("habits", "time_of_day", nullable=False)
    op.alter_column("habits", "sort_order", nullable=False)

    op.create_check_constraint(
        "ck_habits_frequency",
        "habits",
        "(frequency_type = 'daily' AND frequency_value IS NULL)"
        # IS NOT NULL: a NULL BETWEEN makes the check NULL, which passes.
        " OR (frequency_type = 'weekly_count' AND frequency_value IS NOT NULL"
        " AND frequency_value BETWEEN 1 AND 6)"
        " OR (frequency_type = 'weekdays' AND frequency_value IS NOT NULL"
        " AND frequency_value BETWEEN 1 AND 127)",
    )
    op.create_index("ix_habits_user_id_sort_order", "habits", ["user_id", "sort_order"])


def downgrade() -> None:
    op.drop_index("ix_habits_user_id_sort_order", table_name="habits")
    op.drop_constraint("ck_habits_frequency", "habits", type_="check")
    for column in (
        "sort_order",
        "time_of_day",
        "frequency_type",
        "archived_at",
        "frequency_value",
        "icon",
        "color",
    ):
        op.drop_column("habits", column)
    postgresql.ENUM(name="habit_time_of_day").drop(op.get_bind())
    postgresql.ENUM(name="habit_frequency").drop(op.get_bind())
