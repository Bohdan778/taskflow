"""Task business logic. All status changes go through here so that every
change is recorded in task_status_history within the caller's transaction."""

from datetime import UTC, datetime
from decimal import Decimal

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import Task, TaskStatus, TaskStatusHistory

POSITION_STEP = Decimal(1)


async def next_position(session: AsyncSession, user_id: int) -> Decimal:
    """Position that puts a new task at the end of the user's list."""
    last = await session.scalar(
        select(func.max(Task.position)).where(Task.user_id == user_id)
    )
    return POSITION_STEP if last is None else last + POSITION_STEP


async def create_task(session: AsyncSession, user_id: int, **fields) -> Task:
    """Add a task (status todo) plus its initial history record. Does not commit."""
    if fields.get("position") is None:
        fields["position"] = await next_position(session, user_id)
    task = Task(user_id=user_id, status=TaskStatus.TODO, **fields)
    session.add(task)
    await session.flush()
    session.add(
        TaskStatusHistory(task_id=task.id, old_status=None, new_status=task.status)
    )
    await session.refresh(task)  # load server-generated created_at / updated_at
    return task


class InvalidTaskRange(ValueError):
    """start_at is after due_at."""


def update_fields(task: Task, fields: dict) -> None:
    """Apply plain field updates (everything except status) and validate the
    merged start_at/due_at range, which the schema cannot see on a partial update."""
    for name, value in fields.items():
        setattr(task, name, value)
    if (
        task.start_at is not None
        and task.due_at is not None
        and task.start_at > task.due_at
    ):
        raise InvalidTaskRange("start_at must not be after due_at")


def change_status(session: AsyncSession, task: Task, new_status: TaskStatus) -> bool:
    """Set the status and record history. Returns False if nothing changed.
    Also maintains completed_at: set when entering done, cleared when returning
    to todo / in_progress (archiving a finished task keeps it).
    Does not commit: the caller commits task and history together."""
    if task.status == new_status:
        return False
    session.add(
        TaskStatusHistory(
            task_id=task.id, old_status=task.status, new_status=new_status
        )
    )
    task.status = new_status
    if new_status == TaskStatus.DONE:
        if task.completed_at is None:
            task.completed_at = datetime.now(UTC)
    elif new_status != TaskStatus.ARCHIVED:
        task.completed_at = None
    return True
