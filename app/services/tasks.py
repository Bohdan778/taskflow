"""Task business logic. All status changes go through here so that every
change is recorded in task_status_history within the caller's transaction."""

from datetime import UTC, datetime
from decimal import Decimal

from sqlalchemy import Select, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import Task, TaskStatus, TaskStatusHistory
from app.schemas.task import TaskListQuery
from app.services import projects as project_service

POSITION_STEP = Decimal(1)
# tasks.position is Numeric(20, 10): at most 10 digits before the point.
POSITION_LIMIT = Decimal(10) ** 10


class NoRoomAtEnd(ValueError):
    """The last task's position is too close to the column limit to append."""


async def next_position(session: AsyncSession, user_id: int) -> Decimal:
    """Position that puts a new task at the end of the user's list.

    Raises NoRoomAtEnd if that position would not fit in the column (only
    possible after a client set a position near the limit)."""
    last = await session.scalar(
        select(func.max(Task.position)).where(Task.user_id == user_id)
    )
    position = POSITION_STEP if last is None else last + POSITION_STEP
    if position >= POSITION_LIMIT:
        raise NoRoomAtEnd("no room at the end of the list; pass position explicitly")
    return position


_SORT_COLUMNS = {
    "position": Task.position,
    "due_at": Task.due_at,
    "priority": Task.priority,
    "created_at": Task.created_at,
    "updated_at": Task.updated_at,
    "title": Task.title,
}


def _filtered(user_id: int, params: TaskListQuery) -> Select:
    query = select(Task).where(Task.user_id == user_id)
    if params.status:
        query = query.where(Task.status.in_(params.status))
    if params.priority:
        query = query.where(Task.priority.in_(params.priority))
    if params.project_id is not None:
        query = query.where(Task.project_id == params.project_id)
    if params.category is not None:
        query = query.where(Task.category == params.category)
    if params.due_from is not None:
        query = query.where(Task.due_at >= params.due_from)
    if params.due_to is not None:
        query = query.where(Task.due_at < params.due_to)
    return query


async def list_user_tasks(
    session: AsyncSession, user_id: int, params: TaskListQuery
) -> tuple[list[Task], int]:
    """One page of the user's tasks matching the filters (all of them without
    limit), plus the total number of matching tasks. Ties in the sort column
    are broken by id; tasks without the sort value (only due_at can be NULL)
    go last in both directions.

    The total is counted by a window function in the same query as the page,
    so both come from one snapshot. Only a page past the end has no row to
    carry it; then a separate COUNT is run."""
    query = _filtered(user_id, params)

    descending = params.sort.startswith("-")
    column = _SORT_COLUMNS[params.sort.lstrip("-")]
    order = (column.desc() if descending else column.asc()).nulls_last()
    rows = (
        await session.execute(
            query.add_columns(func.count().over())
            .order_by(order, Task.id)
            .limit(params.limit)
            .offset(params.offset)
        )
    ).all()
    if rows:
        return [task for task, _ in rows], rows[0][1]
    if params.offset == 0:
        return [], 0
    total = await session.scalar(select(func.count()).select_from(query.subquery()))
    return [], total or 0


async def create_task(session: AsyncSession, user_id: int, **fields) -> Task:
    """Add a task (status todo) plus its initial history record. Does not commit.

    Raises ProjectNotFound / ProjectArchived if project_id is not an active
    project of this user."""
    if fields.get("project_id") is not None:
        await project_service.ensure_assignable(
            session, user_id, fields["project_id"]
        )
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


async def update_fields(session: AsyncSession, task: Task, fields: dict) -> None:
    """Apply plain field updates (everything except status) and validate the
    merged start_at/due_at range, which the schema cannot see on a partial update.

    Moving the task to another project requires an active project of the same
    user (ProjectNotFound / ProjectArchived). Re-sending the task's current
    project is not a move, so it is allowed even if that project is archived.
    Tasks already inside a project are not touched when it is archived."""
    new_project = fields.get("project_id")
    if new_project is not None and new_project != task.project_id:
        await project_service.ensure_assignable(session, task.user_id, new_project)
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
