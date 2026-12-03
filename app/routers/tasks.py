from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.database import get_session
from app.models import Task, User
from app.schemas.task import TaskCreate, TaskRead, TaskUpdate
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


async def _check_project(
    session: AsyncSession, current_user: User, project_id: int | None
) -> None:
    """A task may only be linked to the current user's own project."""
    if project_id is None:
        return
    try:
        await project_service.ensure_assignable(session, current_user.id, project_id)
    except project_service.ProjectNotFound as e:
        raise HTTPException(status_code=404, detail="Project not found") from e
    except project_service.ProjectArchived as e:
        raise HTTPException(status_code=409, detail="Project is archived") from e


@router.post("", response_model=TaskRead)
async def create_task(
    task: TaskCreate,
    session: AsyncSession = Depends(get_session),
    current_user: User = Depends(get_current_user),
):
    await _check_project(session, current_user, task.project_id)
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
    await session.commit()
    await session.refresh(new_task)
    return new_task


@router.get("", response_model=list[TaskRead])
async def get_tasks(
    project_id: int | None = None,
    session: AsyncSession = Depends(get_session),
    current_user: User = Depends(get_current_user),
):
    query = select(Task).where(Task.user_id == current_user.id)
    if project_id is not None:
        query = query.where(Task.project_id == project_id)
    result = await session.execute(query.order_by(Task.id))
    return result.scalars().all()


@router.get("/{task_id}", response_model=TaskRead)
async def get_task(
    task_id: int,
    session: AsyncSession = Depends(get_session),
    current_user: User = Depends(get_current_user),
):
    return await get_user_task(task_id, session, current_user)


@router.patch("/{task_id}", response_model=TaskRead)
async def update_task(
    task_id: int,
    data: TaskUpdate,
    session: AsyncSession = Depends(get_session),
    current_user: User = Depends(get_current_user),
):
    task = await get_user_task(task_id, session, current_user)

    fields = data.model_dump(exclude_unset=True)
    new_status = fields.pop("status", None)
    await _check_project(session, current_user, fields.get("project_id"))
    try:
        task_service.update_fields(task, fields)
    except task_service.InvalidTaskRange as e:
        raise HTTPException(status_code=422, detail=str(e)) from e
    if new_status is not None:
        task_service.change_status(session, task, new_status)

    await session.commit()
    await session.refresh(task)
    return task


@router.delete("/{task_id}", status_code=204)
async def delete_task(
    task_id: int,
    session: AsyncSession = Depends(get_session),
    current_user: User = Depends(get_current_user),
):
    task = await get_user_task(task_id, session, current_user)
    await session.delete(task)
    await session.commit()
