import enum
from datetime import datetime
from decimal import Decimal

from sqlalchemy import (
    CheckConstraint,
    DateTime,
    Enum,
    ForeignKey,
    ForeignKeyConstraint,
    Index,
    LargeBinary,
    Numeric,
    String,
    Text,
    UniqueConstraint,
    func,
)
from sqlalchemy.orm import Mapped, mapped_column

from app.core.database import Base
from app.core.limits import description_check


class TaskStatus(enum.StrEnum):
    TODO = "todo"
    IN_PROGRESS = "in_progress"
    DONE = "done"
    ARCHIVED = "archived"


# Work still to do: what the dashboard and the bot list as due or overdue.
OPEN_STATUSES = (TaskStatus.TODO, TaskStatus.IN_PROGRESS)


def _status_enum() -> Enum:
    return Enum(
        TaskStatus,
        name="task_status",
        values_callable=lambda e: [m.value for m in e],
    )


class Task(Base):
    __tablename__ = "tasks"
    __table_args__ = (
        description_check("tasks"),
        # The target of events' (task_id, user_id) key (#329).
        UniqueConstraint("id", "user_id", name="uq_tasks_id_user_id"),
        # A task can only be in a project of its own user, whatever writes it
        # (#329): the services check it too (ensure_assignable). Deleting the
        # project clears project_id alone; user_id is NOT NULL.
        ForeignKeyConstraint(
            ["project_id", "user_id"],
            ["projects.id", "projects.user_id"],
            name="fk_tasks_project_same_user",
            ondelete="SET NULL (project_id)",
        ),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    title: Mapped[str] = mapped_column(String(200))
    description: Mapped[str | None] = mapped_column(Text, default=None)
    start_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), default=None)
    # Indexed for the reminders, which look for the deadlines of the next day.
    # Not only the open tasks': the dashboard, analytics and the task list
    # filter all tasks by a due_at range too. The done ones add at most a
    # day of rows to the reminders' range, and their status filter drops them.
    due_at: Mapped[datetime | None] = mapped_column(
        DateTime(timezone=True), default=None, index=True
    )
    estimated_duration: Mapped[int | None] = mapped_column(default=None)  # minutes
    position: Mapped[Decimal] = mapped_column(Numeric(20, 10))
    priority: Mapped[int] = mapped_column(default=3)
    status: Mapped[TaskStatus] = mapped_column(_status_enum(), default=TaskStatus.TODO)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True),
        server_default=func.now(),
        # The database clock, like server_default: created_at and updated_at
        # must not come from two clocks that can disagree (#65). The value is
        # computed in the UPDATE, so a flush expires the attribute: refresh
        # before reading it, or the lazy load fails in an async session.
        onupdate=func.now(),
    )
    completed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), default=None)
    category: Mapped[str | None] = mapped_column(String(50), default=None)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    project_id: Mapped[int | None] = mapped_column(index=True, default=None)


class TaskStatusHistory(Base):
    """One row per status change; old_status is NULL for the initial record."""

    __tablename__ = "task_status_history"
    __table_args__ = (Index("ix_task_status_history_task_id_changed_at", "task_id", "changed_at"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    task_id: Mapped[int] = mapped_column(ForeignKey("tasks.id", ondelete="CASCADE"))
    old_status: Mapped[TaskStatus | None] = mapped_column(_status_enum(), default=None)
    new_status: Mapped[TaskStatus] = mapped_column(_status_enum())
    changed_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class TaskAttachment(Base):
    """A file attached to a task (#258). The bytes live in the row (content,
    deferred: a list does not load them), so they go with the task in the
    same transaction: deleting the task deletes them, and no file on disk
    can be left behind or reached by a path. content_type is the one the
    server checked the file against (tasks.files), never the client's."""

    __tablename__ = "task_attachments"
    __table_args__ = (CheckConstraint("size > 0", name="ck_task_attachments_size"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    task_id: Mapped[int] = mapped_column(ForeignKey("tasks.id", ondelete="CASCADE"), index=True)
    filename: Mapped[str] = mapped_column(String(255))
    content_type: Mapped[str] = mapped_column(String(127))
    size: Mapped[int]
    content: Mapped[bytes] = mapped_column(LargeBinary, deferred=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
