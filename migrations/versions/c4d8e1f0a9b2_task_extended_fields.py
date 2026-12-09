"""task extended fields: start_at, due_at, estimated_duration, position,
updated_at, completed_at

Data transfer rules (no data is lost):
* due_date (date, NOT NULL) -> due_at (timestamptz, nullable): the date becomes
  the END of that day in UTC (YYYY-MM-DD 23:59:59 UTC), i.e. the task is due
  by the end of the day it used to be due on. due_date is made nullable here and
  dropped in the next migration (PLAN.md: never drop the old column in the same
  migration that moves its data).
* position: per user, numbered 1, 2, 3... in id order.
* updated_at: backfilled with created_at.
* completed_at: for tasks already in status 'done' it is backfilled with
  created_at (the real completion time was never recorded).
* created_at and task_status_history.changed_at become timestamptz. Their
  naive values came from now() cast to a timestamp without a zone, that is
  the database session's TimeZone, not UTC (#186). So they are read in the
  database's own TimeZone, and nothing moves; a database running in UTC
  reads them as UTC. As in a8c2e4f6b0d1, env.py reads that zone before it
  sets Alembic's session to UTC (#189); offline (--sql) the plain cast reads
  them in the TimeZone of the session that runs the script. Databases that
  ran the first version of this migration (AT TIME ZONE 'UTC') with another
  TimeZone keep those rows moved by its offset; #186 has the query that
  finds them and moves them back.

NOT NULL columns (position, updated_at) are added in three steps:
nullable -> backfill -> NOT NULL.

Revision ID: c4d8e1f0a9b2
Revises: a3f1c9d2b7e4
Create Date: 2026-12-03 16:00:00.000000

"""
from typing import Sequence, Union

import sqlalchemy as sa
from alembic import context, op

# revision identifiers, used by Alembic.
revision: str = 'c4d8e1f0a9b2'
down_revision: Union[str, Sequence[str], None] = 'a3f1c9d2b7e4'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

TZ = sa.DateTime(timezone=True)


def _on_database_clock(column: str) -> str:
    """USING for the type change: the column read in the database's own
    TimeZone, both ways (timestamp <-> timestamptz)."""
    zone = context.config.attributes.get("database_timezone")
    if zone is None:
        return column
    quoted = zone.replace("'", "''")
    return f"{column} AT TIME ZONE '{quoted}'"


def upgrade() -> None:
    # 1. add new columns (NOT NULL ones as nullable first)
    op.add_column('tasks', sa.Column('start_at', TZ, nullable=True))
    op.add_column('tasks', sa.Column('due_at', TZ, nullable=True))
    op.add_column('tasks', sa.Column('estimated_duration', sa.Integer(), nullable=True))
    op.add_column('tasks', sa.Column('position', sa.Numeric(20, 10), nullable=True))
    op.add_column('tasks', sa.Column('updated_at', TZ, nullable=True))
    op.add_column('tasks', sa.Column('completed_at', TZ, nullable=True))

    # 2. backfill
    op.execute(
        "UPDATE tasks SET due_at = "
        "((due_date + 1)::timestamp - interval '1 second') AT TIME ZONE 'UTC'"
    )
    op.execute(
        "UPDATE tasks t SET position = n.rn FROM ("
        "SELECT id, row_number() OVER (PARTITION BY user_id ORDER BY id) AS rn "
        "FROM tasks) n WHERE t.id = n.id"
    )
    created_at = _on_database_clock("created_at")
    op.execute(f"UPDATE tasks SET updated_at = {created_at}")
    op.execute(f"UPDATE tasks SET completed_at = {created_at} WHERE status = 'done'")

    # 3. constraints and type changes
    op.alter_column('tasks', 'position', nullable=False)
    op.alter_column(
        'tasks', 'updated_at', nullable=False, server_default=sa.text('now()')
    )
    op.execute(
        "ALTER TABLE tasks ALTER COLUMN created_at TYPE timestamptz "
        f"USING {_on_database_clock('created_at')}"
    )
    op.execute(
        "ALTER TABLE task_status_history ALTER COLUMN changed_at TYPE timestamptz "
        f"USING {_on_database_clock('changed_at')}"
    )

    # New tasks no longer write due_date; it is dropped in the next migration.
    op.alter_column('tasks', 'due_date', nullable=True)


def downgrade() -> None:
    # Tasks without a due_date (created after this migration) get the date of
    # due_at, or today when they have no deadline (the old column was required).
    op.execute(
        "UPDATE tasks SET due_date = "
        "COALESCE((due_at AT TIME ZONE 'UTC')::date, (now() AT TIME ZONE 'UTC')::date) "
        "WHERE due_date IS NULL"
    )
    op.alter_column('tasks', 'due_date', nullable=False)

    op.execute(
        "ALTER TABLE task_status_history ALTER COLUMN changed_at TYPE timestamp "
        f"USING {_on_database_clock('changed_at')}"
    )
    op.execute(
        "ALTER TABLE tasks ALTER COLUMN created_at TYPE timestamp "
        f"USING {_on_database_clock('created_at')}"
    )

    op.drop_column('tasks', 'completed_at')
    op.drop_column('tasks', 'updated_at')
    op.drop_column('tasks', 'position')
    op.drop_column('tasks', 'estimated_duration')
    op.drop_column('tasks', 'due_at')
    op.drop_column('tasks', 'start_at')
