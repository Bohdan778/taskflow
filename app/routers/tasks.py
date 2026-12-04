from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, Query, Response
from sqlalchemy.ext.asyncio import AsyncSession

from app.database import get_session
from app.models import Task, User
from app.schemas.common import PathId
from app.schemas.task import (
    TaskCreate,
    TaskListQuery,
    TaskRead,
    TaskReorder,
    TaskStatusUpdate,
    TaskUpdate,
)
from app.security import get_current_user
from app.services import projects as project_service
from app.services import tasks as task_service

router = APIRouter(prefix="/tasks", tags=["tasks"])


async def get_user_task(
    task_id: int, session: AsyncSession, current_user: User
) -> Task:
    task = await session.get(Task, task_id)
    if task is None or task.user_id != current_user.id:
        raise HTTPException(status_code=404, detail="Task not found")
    return task


def _project_error(e: Exception) -> HTTPException:
    if isinstance(e, project_service.ProjectArchived):
        return HTTPException(status_code=409, detail="Project is archived")
    return HTTPException(status_code=404, detail="Project not found")


_PROJECT_ERRORS = (project_service.ProjectNotFound, project_service.ProjectArchived)


@router.post("", response_model=TaskRead)
async def create_task(
    task: TaskCreate,
    session: AsyncSession = Depends(get_session),
    current_user: User = Depends(get_current_user),
):
    try:
        new_task = await task_service.create_task(
            session,
            current_user.id,
            title=task.title,
            description=task.description,
            start_at=task.start_at,
            due_at=task.due_at,
            estimated_duration=task.estimated_duration,
            position=task.position,
            priority=task.priority,
            category=task.category,
            project_id=task.project_id,
        )
    except _PROJECT_ERRORS as e:
        raise _project_error(e) from e
    except task_service.NoRoomAtEnd as e:
        raise HTTPException(status_code=409, detail=str(e)) from e
    await session.commit()
    await session.refresh(new_task)
    return new_task


@router.get(
    "",
    response_model=list[TaskRead],
    responses={
        200: {
            "headers": {
                "X-Total-Count": {
                    "description": "Tasks matching the filters, ignoring limit/offset",
                    "schema": {"type": "integer"},
                }
            }
        }
    },
)
async def get_tasks(
    params: Annotated[TaskListQuery, Query()],
    response: Response,
    session: AsyncSession = Depends(get_session),
    current_user: User = Depends(get_current_user),
):
    """Filter, sort and paginate the current user's tasks. The number of tasks
    matching the filters (ignoring limit/offset) is in X-Total-Count."""
    tasks, total = await task_service.list_user_tasks(
        session, current_user.id, params
    )
    response.headers["X-Total-Count"] = str(total)
    return tasks


# Declared before the /{task_id} routes: otherwise "reorder" would be taken
# for a task id and rejected as not an integer.
@router.patch("/reorder", response_model=TaskRead)
async def reorder_task(
    data: TaskReorder,
    session: AsyncSession = Depends(get_session),
    current_user: User = Depends(get_current_user),
):
    """Kanban drag and drop: put task_id into the status column right below
    after_id (the card just above the drop spot), or at the top of the column
    when after_id is null. Returns the moved task.

    A column is the user's tasks with that status in the order of
    GET /tasks?status=<status>&sort=position. The server picks the position
    (fractional, between the neighbours); other cards may get new positions
    when a column runs out of room, but their order never changes.

    404 if task_id or after_id is not one of your tasks; 409 if after_id is
    in another column (reload the board); 422 if after_id equals task_id."""
    try:
        task = await task_service.move_task(
            session, current_user.id, data.task_id, data.status, data.after_id
        )
    except task_service.TaskNotFound as e:
        detail = "Task not found" if e.which == "task" else "after_id task not found"
        raise HTTPException(status_code=404, detail=detail) from e
    except task_service.AnchorNotInColumn as e:
        raise HTTPException(status_code=409, detail=str(e)) from e
    await session.commit()
    await session.refresh(task)
    return task


@router.get("/{task_id}", response_model=TaskRead)
async def get_task(
    task_id: PathId,
    session: AsyncSession = Depends(get_session),
    current_user: User = Depends(get_current_user),
):
    return await get_user_task(task_id, session, current_user)


@router.patch("/{task_id}", response_model=TaskRead)
async def update_task(
    task_id: PathId,
    data: TaskUpdate,
    session: AsyncSession = Depends(get_session),
    current_user: User = Depends(get_current_user),
):
    fields = data.model_dump(exclude_unset=True)
    if "status" in fields or "position" in fields:
        await task_service.lock_board(session, current_user.id)
    task = await get_user_task(task_id, session, current_user)

    new_status = fields.pop("status", None)
    try:
        await task_service.update_fields(session, task, fields)
    except task_service.InvalidTaskRange as e:
        raise HTTPException(status_code=422, detail=str(e)) from e
    except _PROJECT_ERRORS as e:
        raise _project_error(e) from e
    if new_status is not None:
        task_service.change_status(session, task, new_status)

    await session.commit()
    await session.refresh(task)
    return task


@router.patch("/{task_id}/status", response_model=TaskRead)
async def update_task_status(
    task_id: PathId,
    data: TaskStatusUpdate,
    session: AsyncSession = Depends(get_session),
    current_user: User = Depends(get_current_user),
):
    """Move the task to another column. The change is recorded in the status
    history and maintains completed_at; the position stays as it is."""
    try:
        task = await task_service.set_status(
            session, current_user.id, task_id, data.status
        )
    except task_service.TaskNotFound as e:
        raise HTTPException(status_code=404, detail="Task not found") from e
    await session.commit()
    await session.refresh(task)
    return task


@router.delete("/{task_id}", status_code=204)
async def delete_task(
    task_id: PathId,
    session: AsyncSession = Depends(get_session),
    current_user: User = Depends(get_current_user),
):
    task = await get_user_task(task_id, session, current_user)
    await session.delete(task)
    await session.commit()
