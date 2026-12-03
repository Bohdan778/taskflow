"""Task business logic. All status changes go through here so that every
change is recorded in task_status_history within the caller's transaction."""

from sqlalchemy.ext.asyncio import AsyncSession

from app.models import Task, TaskStatus, TaskStatusHistory


async def create_task(session: AsyncSession, user_id: int, **fields) -> Task:
    """Add a task (status todo) plus its initial history record. Does not commit."""
    task = Task(user_id=user_id, status=TaskStatus.TODO, **fields)
    session.add(task)
    await session.flush()
    session.add(
        TaskStatusHistory(task_id=task.id, old_status=None, new_status=task.status)
    )
    return task


def change_status(session: AsyncSession, task: Task, new_status: TaskStatus) -> bool:
    """Set the status and record history. Returns False if nothing changed.
    Does not commit: the caller commits task and history together."""
    if task.status == new_status:
        return False
    session.add(
        TaskStatusHistory(
            task_id=task.id, old_status=task.status, new_status=new_status
        )
    )
    task.status = new_status
    return True
