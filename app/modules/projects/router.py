from fastapi import APIRouter, Depends, HTTPException, Query
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import INT_MAX, get_session
from app.core.dependencies import get_current_user
from app.modules.projects import service as project_service
from app.modules.projects.models import Project, ProjectStatus
from app.modules.projects.schemas import ProjectCreate, ProjectRead, ProjectUpdate
from app.modules.users.models import User
from app.schemas.common import PathId

router = APIRouter(prefix="/projects", tags=["projects"])


async def get_user_project(project_id: int, session: AsyncSession, current_user: User) -> Project:
    project = await project_service.get_user_project(session, current_user.id, project_id)
    if project is None:
        raise HTTPException(status_code=404, detail="Project not found")
    return project


@router.post("", response_model=ProjectRead, status_code=201)
async def create_project(
    data: ProjectCreate,
    session: AsyncSession = Depends(get_session),
    current_user: User = Depends(get_current_user),
):
    project = await project_service.create_project(session, current_user.id, **data.model_dump())
    await session.commit()
    return project


@router.get("", response_model=list[ProjectRead])
async def list_projects(
    status: ProjectStatus | None = None,
    limit: int = Query(100, ge=1, le=500),
    offset: int = Query(0, ge=0, le=INT_MAX),
    session: AsyncSession = Depends(get_session),
    current_user: User = Depends(get_current_user),
):
    return await project_service.list_user_projects(
        session, current_user.id, status=status, limit=limit, offset=offset
    )


@router.get("/{project_id}", response_model=ProjectRead)
async def get_project(
    project_id: PathId,
    session: AsyncSession = Depends(get_session),
    current_user: User = Depends(get_current_user),
):
    return await get_user_project(project_id, session, current_user)


@router.patch("/{project_id}", response_model=ProjectRead)
async def update_project(
    data: ProjectUpdate,
    project_id: PathId,
    session: AsyncSession = Depends(get_session),
    current_user: User = Depends(get_current_user),
):
    try:
        project = await project_service.update_project(
            session, current_user.id, project_id, data.model_dump(exclude_unset=True)
        )
    except project_service.ProjectNotFound as e:
        raise HTTPException(status_code=404, detail="Project not found") from e
    await session.commit()
    return project


@router.delete("/{project_id}", status_code=204)
async def delete_project(
    project_id: PathId,
    session: AsyncSession = Depends(get_session),
    current_user: User = Depends(get_current_user),
):
    project = await get_user_project(project_id, session, current_user)
    await project_service.delete_project(session, project)
    await session.commit()
