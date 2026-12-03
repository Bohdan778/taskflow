"""create projects and tasks.project_id

Adds the projects table and a nullable tasks.project_id (ON DELETE SET NULL,
indexed). No backfill: every existing task simply has no project.

Revision ID: e7a2b4c6d8f0
Revises: d5e9f2a1b3c4
Create Date: 2026-12-03 16:00:00.000000

"""
from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

# revision identifiers, used by Alembic.
revision: str = 'e7a2b4c6d8f0'
down_revision: Union[str, Sequence[str], None] = 'd5e9f2a1b3c4'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

VALUES = ('active', 'archived')


def upgrade() -> None:
    postgresql.ENUM(*VALUES, name='project_status').create(op.get_bind())
    op.create_table(
        'projects',
        sa.Column('id', sa.Integer(), nullable=False),
        sa.Column('user_id', sa.Integer(), nullable=False),
        sa.Column('name', sa.String(length=100), nullable=False),
        sa.Column('description', sa.Text(), nullable=True),
        sa.Column('color', sa.String(length=32), nullable=True),
        sa.Column(
            'status',
            postgresql.ENUM(*VALUES, name='project_status', create_type=False),
            nullable=False,
        ),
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
        sa.PrimaryKeyConstraint('id'),
    )
    op.create_index('ix_projects_user_id', 'projects', ['user_id'])

    op.add_column('tasks', sa.Column('project_id', sa.Integer(), nullable=True))
    op.create_foreign_key(
        'fk_tasks_project_id_projects',
        'tasks',
        'projects',
        ['project_id'],
        ['id'],
        ondelete='SET NULL',
    )
    op.create_index('ix_tasks_project_id', 'tasks', ['project_id'])


def downgrade() -> None:
    op.drop_index('ix_tasks_project_id', table_name='tasks')
    op.drop_constraint('fk_tasks_project_id_projects', 'tasks', type_='foreignkey')
    op.drop_column('tasks', 'project_id')
    op.drop_index('ix_projects_user_id', table_name='projects')
    op.drop_table('projects')
    postgresql.ENUM(*VALUES, name='project_status').drop(op.get_bind())
