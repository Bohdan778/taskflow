"""user_settings: a working day may end at 00:00, the end of the day

#89: work_day_end = 00:00 is the midnight that ends the working day, so
16:00-00:00 is possible; any other end must still be after the start (no
overnight hours). Only the CHECK changes: existing rows already pass the
new one and are kept as they are (23:59 stays 23:59).

The downgrade restores the old CHECK, which has no way to say 24:00: a
day that ends at 00:00 ends at 23:59 again, the workaround before #89, or
at 23:59:59.999999, the last moment of the day, if it starts at 23:59 or
later; a day that starts at that last moment starts one microsecond
earlier.

Revision ID: a4c8e2f6b0d3
Revises: e9b3d5f7a1c2
Create Date: 2026-12-06 23:30:00.000000

"""

from typing import Sequence, Union

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "a4c8e2f6b0d3"
down_revision: Union[str, Sequence[str], None] = "e9b3d5f7a1c2"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

NAME = "ck_user_settings_work_day_order"


def upgrade() -> None:
    op.drop_constraint(NAME, "user_settings", type_="check")
    op.create_check_constraint(
        NAME, "user_settings", "work_day_end > work_day_start OR work_day_end = '00:00'"
    )


def downgrade() -> None:
    op.drop_constraint(NAME, "user_settings", type_="check")
    # A day that starts at the last moment has no later end: its start moves
    # back the least it can, one microsecond.
    op.execute(
        "UPDATE user_settings SET work_day_start = time '23:59:59.999998' "
        "WHERE work_day_end = '00:00' AND work_day_start = '23:59:59.999999'"
    )
    op.execute(
        "UPDATE user_settings SET work_day_end = CASE "
        "WHEN work_day_start < '23:59' THEN time '23:59' ELSE time '23:59:59.999999' END "
        "WHERE work_day_end = '00:00'"
    )
    op.create_check_constraint(NAME, "user_settings", "work_day_end > work_day_start")
