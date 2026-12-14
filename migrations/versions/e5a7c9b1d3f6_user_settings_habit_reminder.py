"""user_settings: the Telegram habit reminder

For #201: a list of the habits not yet marked, at habit_reminder_time
(local), every day. Existing users get it on, at 20:00.
NOT NULL is added in three steps (nullable, backfill, NOT NULL).

Revision ID: e5a7c9b1d3f6
Revises: d4f6a8c0e2b4
Create Date: 2026-12-14 21:00:00.000000

"""

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "e5a7c9b1d3f6"
down_revision: Union[str, Sequence[str], None] = "d4f6a8c0e2b4"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

COLUMNS = (
    ("remind_habits", sa.Boolean(), "true"),
    ("habit_reminder_time", sa.Time(), "'20:00'"),
)


def upgrade() -> None:
    for name, type_, _ in COLUMNS:
        op.add_column("user_settings", sa.Column(name, type_, nullable=True))
    op.execute(
        "UPDATE user_settings SET "
        + ", ".join(f"{name} = {default}" for name, _, default in COLUMNS)
    )
    for name, type_, default in COLUMNS:
        op.alter_column(
            "user_settings",
            name,
            existing_type=type_,
            nullable=False,
            server_default=sa.text(default),
        )


def downgrade() -> None:
    for name, _, _ in reversed(COLUMNS):
        op.drop_column("user_settings", name)
