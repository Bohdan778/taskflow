"""Project business logic. Every lookup is scoped to the owning user."""

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import Project


async def get_user_project(
    session: AsyncSession, user_id: int, project_id: int
) -> Project | None:
    """The project, or None if it does not exist or belongs to someone else."""
    return await session.scalar(
        select(Project).where(Project.id == project_id, Project.user_id == user_id)
    )


class ProjectNotFound(LookupError):
    """The project does not exist or belongs to another user."""


async def ensure_assignable(
    session: AsyncSession, user_id: int, project_id: int
) -> Project:
    """The user's project that a task may be linked to; raises ProjectNotFound."""
    project = await get_user_project(session, user_id, project_id)
    if project is None:
        raise ProjectNotFound(project_id)
    return project


async def list_user_projects(session: AsyncSession, user_id: int) -> list[Project]:
    result = await session.scalars(
        select(Project).where(Project.user_id == user_id).order_by(Project.id)
    )
    return list(result)


async def create_project(session: AsyncSession, user_id: int, **fields) -> Project:
    """Add a project. Does not commit."""
    project = Project(user_id=user_id, **fields)
    session.add(project)
    await session.flush()
    await session.refresh(project)  # load server-generated timestamps
    return project


def update_project(project: Project, fields: dict) -> None:
    """Apply a partial update (only the fields present in `fields`)."""
    for name, value in fields.items():
        setattr(project, name, value)
