"""add user_id to tasks

Revision ID: 380b65a76141
Revises: d247920e1c8e
Create Date: 2026-09-28 13:13:27.338208

"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa


# revision identifiers, used by Alembic.
revision: str = '380b65a76141'
down_revision: Union[str, Sequence[str], None] = 'd247920e1c8e'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    """Upgrade schema.

    Staged so it also works on a database that already has tasks:
    nullable column -> backfill -> NOT NULL.
    Existing tasks had no owner; they are assigned to the earliest user.
    If tasks exist but there is no user to own them, fail loudly instead of
    losing or inventing data.
    """
    op.add_column('tasks', sa.Column('user_id', sa.Integer(), nullable=True))

    bind = op.get_bind()
    orphans = bind.execute(sa.text("SELECT count(*) FROM tasks")).scalar_one()
    if orphans:
        owner_id = bind.execute(sa.text("SELECT min(id) FROM users")).scalar_one()
        if owner_id is None:
            raise RuntimeError(
                f"Cannot add tasks.user_id: {orphans} existing task(s) have no owner "
                "and there are no users. Register a user (or delete the tasks) and "
                "run the migration again."
            )
        bind.execute(
            sa.text("UPDATE tasks SET user_id = :owner WHERE user_id IS NULL"),
            {"owner": owner_id},
        )

    op.alter_column('tasks', 'user_id', nullable=False)
    op.create_index(op.f('ix_tasks_user_id'), 'tasks', ['user_id'], unique=False)
    op.create_foreign_key(
        'tasks_user_id_fkey', 'tasks', 'users', ['user_id'], ['id'], ondelete='CASCADE'
    )


def downgrade() -> None:
    """Downgrade schema."""
    op.drop_constraint('tasks_user_id_fkey', 'tasks', type_='foreignkey')
    op.drop_index(op.f('ix_tasks_user_id'), table_name='tasks')
    op.drop_column('tasks', 'user_id')
