"""tasks.project_id and schedule_events.task_id point to rows of the same user;
task_attachments.content stored uncompressed

For #329 (defense in depth): the services already refuse a task in another
user's project and an event linked to another user's task
(ensure_assignable, ensure_linkable); now the database does too, with
foreign keys over (project_id, user_id) and (task_id, user_id). Their
targets need UNIQUE (id, user_id) on projects and tasks. Deleting the
project or the task clears only project_id / task_id (ON DELETE SET NULL
with a column list, PostgreSQL 15+).

A link to another user's row cannot be made through the API; if one exists
anyway (written by hand), it is cleared first, as the API would never have
kept it, and the count is printed.

Downloads read a file a chunk at a time with substring() (#329). On a
compressed value each chunk decompresses everything before it; with
STORAGE EXTERNAL (out of line, not compressed) a chunk reads only its own
TOAST pieces. It applies to files written from now on; most attached
formats (PDF, PNG, docx) are compressed already.

Revision ID: a3c5e7f9b1d2
Revises: c2e4a6b8d0f1
Create Date: 2026-12-22 11:30:00

"""

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "a3c5e7f9b1d2"
down_revision: Union[str, Sequence[str], None] = "c2e4a6b8d0f1"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    bind = op.get_bind()
    tasks = bind.execute(
        sa.text(
            "UPDATE tasks t SET project_id = NULL FROM projects p "
            "WHERE p.id = t.project_id AND p.user_id <> t.user_id"
        )
    ).rowcount
    events = bind.execute(
        sa.text(
            "UPDATE schedule_events e SET task_id = NULL FROM tasks t "
            "WHERE t.id = e.task_id AND t.user_id <> e.user_id"
        )
    ).rowcount
    if tasks or events:
        print(
            f"Cleared links to another user's rows: {tasks} task project(s), "
            f"{events} event task(s)."
        )

    op.create_unique_constraint("uq_projects_id_user_id", "projects", ["id", "user_id"])
    op.create_unique_constraint("uq_tasks_id_user_id", "tasks", ["id", "user_id"])

    op.drop_constraint("fk_tasks_project_id_projects", "tasks", type_="foreignkey")
    op.create_foreign_key(
        "fk_tasks_project_same_user",
        "tasks",
        "projects",
        ["project_id", "user_id"],
        ["id", "user_id"],
        ondelete="SET NULL (project_id)",
    )
    op.drop_constraint("schedule_events_task_id_fkey", "schedule_events", type_="foreignkey")
    op.create_foreign_key(
        "fk_schedule_events_task_same_user",
        "schedule_events",
        "tasks",
        ["task_id", "user_id"],
        ["id", "user_id"],
        ondelete="SET NULL (task_id)",
    )
    op.execute("ALTER TABLE task_attachments ALTER COLUMN content SET STORAGE EXTERNAL")


def downgrade() -> None:
    op.execute("ALTER TABLE task_attachments ALTER COLUMN content SET STORAGE EXTENDED")
    op.drop_constraint("fk_schedule_events_task_same_user", "schedule_events", type_="foreignkey")
    op.create_foreign_key(
        "schedule_events_task_id_fkey",
        "schedule_events",
        "tasks",
        ["task_id"],
        ["id"],
        ondelete="SET NULL",
    )
    op.drop_constraint("fk_tasks_project_same_user", "tasks", type_="foreignkey")
    op.create_foreign_key(
        "fk_tasks_project_id_projects",
        "tasks",
        "projects",
        ["project_id"],
        ["id"],
        ondelete="SET NULL",
    )
    op.drop_constraint("uq_tasks_id_user_id", "tasks", type_="unique")
    op.drop_constraint("uq_projects_id_user_id", "projects", type_="unique")
