"""task status enum and task_status_history

Replaces tasks.completed (bool) with tasks.status (todo/in_progress/done/archived)
and adds task_status_history. Steps are ordered so no data is lost:
status nullable -> backfill -> NOT NULL -> history table with one initial
record per existing task (old_status NULL, changed_at = task.created_at)
-> drop completed.

Revision ID: a3f1c9d2b7e4
Revises: 12c17048a8ff
Create Date: 2026-12-03 15:00:00.000000

"""
from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

# revision identifiers, used by Alembic.
revision: str = 'a3f1c9d2b7e4'
down_revision: Union[str, Sequence[str], None] = '12c17048a8ff'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

VALUES = ('todo', 'in_progress', 'done', 'archived')


def _enum() -> postgresql.ENUM:
    return postgresql.ENUM(*VALUES, name='task_status', create_type=False)


def upgrade() -> None:
    postgresql.ENUM(*VALUES, name='task_status').create(op.get_bind())

    # 1. add nullable, 2. backfill, 3. NOT NULL
    op.add_column('tasks', sa.Column('status', _enum(), nullable=True))
    op.execute(
        "UPDATE tasks SET status = "
        "CASE WHEN completed THEN 'done'::task_status ELSE 'todo'::task_status END"
    )
    op.alter_column('tasks', 'status', nullable=False)

    op.create_table(
        'task_status_history',
        sa.Column('id', sa.Integer(), nullable=False),
        sa.Column('task_id', sa.Integer(), nullable=False),
        sa.Column('old_status', _enum(), nullable=True),
        sa.Column('new_status', _enum(), nullable=False),
        sa.Column(
            'changed_at', sa.DateTime(), server_default=sa.text('now()'), nullable=False
        ),
        sa.ForeignKeyConstraint(['task_id'], ['tasks.id'], ondelete='CASCADE'),
        sa.PrimaryKeyConstraint('id'),
    )
    op.create_index(
        'ix_task_status_history_task_id_changed_at',
        'task_status_history',
        ['task_id', 'changed_at'],
    )
    # Initial history record for every existing task.
    op.execute(
        "INSERT INTO task_status_history (task_id, old_status, new_status, changed_at) "
        "SELECT id, NULL, status, created_at FROM tasks"
    )

    # Only now that the data lives in `status`, drop the old column.
    op.drop_column('tasks', 'completed')


def downgrade() -> None:
    op.add_column(
        'tasks',
        sa.Column('completed', sa.Boolean(), server_default=sa.false(), nullable=False),
    )
    op.execute("UPDATE tasks SET completed = (status = 'done')")
    op.alter_column('tasks', 'completed', server_default=None)

    op.drop_index(
        'ix_task_status_history_task_id_changed_at', table_name='task_status_history'
    )
    op.drop_table('task_status_history')
    op.drop_column('tasks', 'status')
    postgresql.ENUM(name='task_status').drop(op.get_bind())
