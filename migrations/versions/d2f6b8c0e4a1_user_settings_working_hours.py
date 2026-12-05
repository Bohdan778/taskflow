"""user_settings: working hours and working days

For free time slots (#24). Local time in the user's timezone; ISO weekdays
(Monday 1 .. Sunday 7). Existing users get 09:00-18:00, Monday to Friday.
NOT NULL is added in three steps (nullable, backfill, NOT NULL).

Revision ID: d2f6b8c0e4a1
Revises: c1e5a7b9d3f2
Create Date: 2026-12-05 22:00:00.000000

"""

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

# revision identifiers, used by Alembic.
revision: str = "d2f6b8c0e4a1"
down_revision: Union[str, Sequence[str], None] = "c1e5a7b9d3f2"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

COLUMNS = (
    ("work_day_start", sa.Time(), "'09:00'"),
    ("work_day_end", sa.Time(), "'18:00'"),
    ("work_days", postgresql.ARRAY(sa.SmallInteger()), "'{1,2,3,4,5}'"),
)
CHECKS = (
    ("ck_user_settings_work_day_order", "work_day_end > work_day_start"),
    (
        "ck_user_settings_work_days",
        "cardinality(work_days) > 0 AND work_days <@ '{1,2,3,4,5,6,7}'::smallint[]",
    ),
)


def upgrade() -> None:
    for name, type_, default in COLUMNS:
        op.add_column("user_settings", sa.Column(name, type_, nullable=True))
    op.execute(
        "UPDATE user_settings SET work_day_start = '09:00', work_day_end = '18:00', "
        "work_days = '{1,2,3,4,5}'"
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
