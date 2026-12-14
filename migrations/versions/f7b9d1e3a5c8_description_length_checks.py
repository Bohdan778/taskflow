"""descriptions: at most 5000 characters

For #253: a CHECK on tasks, habits, schedule_events and projects, the same
limit the API holds (app/core/limits.py). Descriptions already longer are
the user's text: the migration names the tables that hold them and stops,
rather than cut them.

Revision ID: f7b9d1e3a5c8
Revises: e5a7c9b1d3f6
Create Date: 2026-12-14 23:00:00.000000

"""

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "f7b9d1e3a5c8"
down_revision: Union[str, Sequence[str], None] = "e5a7c9b1d3f6"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

# The value of DESCRIPTION_MAX when this revision was written: a migration
# does not follow later changes of the constant.
LIMIT = 5000
TABLES = ("tasks", "habits", "schedule_events", "projects")


def _name(table: str) -> str:
    return f"ck_{table}_description_length"


def upgrade() -> None:
    bind = op.get_bind()
    long = {
        table: bind.execute(
            sa.text(f"SELECT count(*) FROM {table} WHERE char_length(description) > :n"),
            {"n": LIMIT},
        ).scalar_one()
        for table in TABLES
    }
    found = ", ".join(f"{table}: {n}" for table, n in long.items() if n)
    if found:
        raise RuntimeError(
            f"Cannot limit descriptions to {LIMIT} characters: rows with a longer "
            f"description ({found}). Shorten them and run the migration again."
        )
    for table in TABLES:
        op.create_check_constraint(
            _name(table), table, f"char_length(description) <= {LIMIT}"
        )


def downgrade() -> None:
    for table in reversed(TABLES):
        op.drop_constraint(_name(table), table)
