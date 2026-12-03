import enum
from datetime import date, datetime

from sqlalchemy import Enum, ForeignKey, Index, String, Text, func
from sqlalchemy.orm import Mapped, mapped_column

from app.database import Base


class TaskStatus(enum.StrEnum):
    TODO = "todo"
    IN_PROGRESS = "in_progress"
    DONE = "done"
    ARCHIVED = "archived"


def _status_enum() -> Enum:
    return Enum(
        TaskStatus,
        name="task_status",
        values_callable=lambda e: [m.value for m in e],
    )


class Task(Base):
    __tablename__ = "tasks"

    id: Mapped[int] = mapped_column(primary_key=True)
    title: Mapped[str] = mapped_column(String(200))
    description: Mapped[str | None] = mapped_column(Text, default=None)
    due_date: Mapped[date]
    priority: Mapped[int] = mapped_column(default=3)
    status: Mapped[TaskStatus] = mapped_column(
        _status_enum(), default=TaskStatus.TODO
    )
    created_at: Mapped[datetime] = mapped_column(server_default=func.now())
    category: Mapped[str | None] = mapped_column(String(50), default=None)
    user_id: Mapped[int] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), index=True
    )


class TaskStatusHistory(Base):
    """One row per status change; old_status is NULL for the initial record."""

    __tablename__ = "task_status_history"
    __table_args__ = (
        Index("ix_task_status_history_task_id_changed_at", "task_id", "changed_at"),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    task_id: Mapped[int] = mapped_column(ForeignKey("tasks.id", ondelete="CASCADE"))
    old_status: Mapped[TaskStatus | None] = mapped_column(_status_enum(), default=None)
    new_status: Mapped[TaskStatus] = mapped_column(_status_enum())
    changed_at: Mapped[datetime] = mapped_column(server_default=func.now())
