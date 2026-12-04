"""create user_settings

One row per user with an IANA timezone (default 'UTC'). Every existing user
gets a row with the default, so the table never lags behind users.

Revision ID: 1aecec0dc4c2
Revises: f3a9c1e5b7d2
Create Date: 2026-12-04 18:00:00.000000

"""
from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = '1aecec0dc4c2'
down_revision: Union[str, Sequence[str], None] = 'f3a9c1e5b7d2'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        'user_settings',
        sa.Column('user_id', sa.Integer(), nullable=False),
        sa.Column('timezone', sa.String(length=64), server_default='UTC', nullable=False),
        sa.Column(
            'created_at',
            sa.DateTime(timezone=True),
            server_default=sa.text('now()'),
            nullable=False,
        ),
        sa.Column(
            'updated_at',
            sa.DateTime(timezone=True),
            server_default=sa.text('now()'),
            nullable=False,
        ),
        sa.ForeignKeyConstraint(['user_id'], ['users.id'], ondelete='CASCADE'),
        sa.PrimaryKeyConstraint('user_id'),
    )
    op.execute('INSERT INTO user_settings (user_id) SELECT id FROM users')


def downgrade() -> None:
    op.drop_table('user_settings')
