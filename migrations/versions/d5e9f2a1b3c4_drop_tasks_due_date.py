"""drop tasks.due_date

The data was moved to tasks.due_at by the previous migration (end of the day
in UTC), so the old column can go.

Revision ID: d5e9f2a1b3c4
Revises: c4d8e1f0a9b2
Create Date: 2026-12-03 16:10:00.000000

"""
from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = 'd5e9f2a1b3c4'
down_revision: Union[str, Sequence[str], None] = 'c4d8e1f0a9b2'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.drop_column('tasks', 'due_date')


def downgrade() -> None:
    op.add_column('tasks', sa.Column('due_date', sa.Date(), nullable=True))
    op.execute(
        "UPDATE tasks SET due_date = "
        "(due_at AT TIME ZONE 'UTC')::date"
    )
