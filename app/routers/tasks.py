from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.database import get_session
from app.models import Task, User
from app.schemas.task import TaskCreate, TaskRead, TaskUpdate
from app.security import get_current_user
from app.services import tasks as task_service

router = APIRouter(prefix="/tasks", tags=["tasks"])


async def get_user_task(
    task_id: int, session: AsyncSession, current_user: User
) -> Task:
    task = await session.get(Task, task_id)
    if task is None or task.user_id != current_user.id:
        raise HTTPException(status_code=404, detail="Task not found")
    return task


@router.post("", response_model=TaskRead)
async def create_task(
    task: TaskCreate,
    session: AsyncSession = Depends(get_session),
    current_user: User = Depends(get_current_user),
):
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
    )
    await session.commit()
    await session.refresh(new_task)
    return new_task


@router.get("", response_model=list[TaskRead])
async def get_tasks(
    session: AsyncSession = Depends(get_session),
    current_user: User = Depends(get_current_user),
):
    result = await session.execute(
        select(Task).where(Task.user_id == current_user.id).order_by(Task.id)
    )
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
    for field, value in fields.items():
        setattr(task, field, value)
    if (
        task.start_at is not None
        and task.due_at is not None
        and task.start_at > task.due_at
    ):
        raise HTTPException(status_code=422, detail="start_at must not be after due_at")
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
