"""user_settings: Telegram reminder switches and lead times

For reminders (#32). Existing users get every reminder on, 60 minutes
before a task's deadline and 15 before an event's start.
NOT NULL is added in three steps (nullable, backfill, NOT NULL).

Revision ID: c3e7a9b1d5f4
Revises: b6d1f3a5c7e9
Create Date: 2026-12-08 21:00:00.000000

"""

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "c3e7a9b1d5f4"
down_revision: Union[str, Sequence[str], None] = "b6d1f3a5c7e9"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

COLUMNS = (
    ("remind_task_due", sa.Boolean(), "true"),
    ("task_due_lead_minutes", sa.SmallInteger(), "60"),
    ("remind_event_start", sa.Boolean(), "true"),
    ("event_start_lead_minutes", sa.SmallInteger(), "15"),
    ("morning_plan", sa.Boolean(), "true"),
    ("evening_summary", sa.Boolean(), "true"),
)
CHECKS = (
    ("ck_user_settings_task_due_lead", "task_due_lead_minutes BETWEEN 1 AND 1440"),
    ("ck_user_settings_event_start_lead", "event_start_lead_minutes BETWEEN 1 AND 1440"),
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
    for name, condition in CHECKS:
        op.create_check_constraint(name, "user_settings", condition)


def downgrade() -> None:
    for name, _ in CHECKS:
        op.drop_constraint(name, "user_settings")
    for name, _, _ in reversed(COLUMNS):
        op.drop_column("user_settings", name)
