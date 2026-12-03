from fastapi import APIRouter, Depends, HTTPException, Path, Query
from sqlalchemy.ext.asyncio import AsyncSession

from app.database import get_session
from app.models import Project, ProjectStatus, User
from app.schemas.project import (
    PROJECT_ID_MAX,
    ProjectCreate,
    ProjectRead,
    ProjectUpdate,
)
from app.security import get_current_user
from app.services import projects as project_service

router = APIRouter(prefix="/projects", tags=["projects"])


async def get_user_project(
    project_id: int, session: AsyncSession, current_user: User
) -> Project:
    project = await project_service.get_user_project(
        session, current_user.id, project_id
    )
    if project is None:
        raise HTTPException(status_code=404, detail="Project not found")
    return project


@router.post("", response_model=ProjectRead, status_code=201)
async def create_project(
    data: ProjectCreate,
    session: AsyncSession = Depends(get_session),
    current_user: User = Depends(get_current_user),
):
    project = await project_service.create_project(
        session, current_user.id, **data.model_dump()
    )
    await session.commit()
    await session.refresh(project)
    return project


@router.get("", response_model=list[ProjectRead])
async def list_projects(
    status: ProjectStatus | None = None,
    limit: int = Query(100, ge=1, le=500),
    offset: int = Query(0, ge=0, le=PROJECT_ID_MAX),
    session: AsyncSession = Depends(get_session),
    current_user: User = Depends(get_current_user),
):
    return await project_service.list_user_projects(
        session, current_user.id, status=status, limit=limit, offset=offset
    )


@router.get("/{project_id}", response_model=ProjectRead)
async def get_project(
    project_id: int = Path(ge=1, le=PROJECT_ID_MAX),
    session: AsyncSession = Depends(get_session),
    current_user: User = Depends(get_current_user),
):
    return await get_user_project(project_id, session, current_user)


@router.patch("/{project_id}", response_model=ProjectRead)
async def update_project(
    data: ProjectUpdate,
    project_id: int = Path(ge=1, le=PROJECT_ID_MAX),
    session: AsyncSession = Depends(get_session),
    current_user: User = Depends(get_current_user),
):
    project = await get_user_project(project_id, session, current_user)
    project_service.update_project(project, data.model_dump(exclude_unset=True))
    await session.commit()
    await session.refresh(project)
    return project


@router.delete("/{project_id}", status_code=204)
async def delete_project(
    project_id: int = Path(ge=1, le=PROJECT_ID_MAX),
    session: AsyncSession = Depends(get_session),
    current_user: User = Depends(get_current_user),
):
    project = await get_user_project(project_id, session, current_user)
    await project_service.delete_project(session, project)
    await session.commit()
