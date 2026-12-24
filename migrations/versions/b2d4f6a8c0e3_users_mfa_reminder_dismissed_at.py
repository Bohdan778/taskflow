"""users.mfa_reminder_dismissed_at

For #404: when the user last closed the reminder to turn on two-step login.
A nullable column with no data to carry over: every user starts with the
reminder open. Downgrading drops it: closed reminders show again.

Revision ID: b2d4f6a8c0e3
Revises: a2c4e6b8d0f3
Create Date: 2026-12-24 00:00:00

"""

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "b2d4f6a8c0e3"
down_revision: Union[str, Sequence[str], None] = "a2c4e6b8d0f3"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column(
        "users",
        sa.Column("mfa_reminder_dismissed_at", sa.DateTime(timezone=True), nullable=True),
    )


def downgrade() -> None:
    op.drop_column("users", "mfa_reminder_dismissed_at")
