"""Project business logic. Every lookup is scoped to the owning user."""

from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models import Project, ProjectStatus


async def get_user_project(
    session: AsyncSession, user_id: int, project_id: int
) -> Project | None:
    """The project, or None if it does not exist or belongs to someone else."""
    return await session.scalar(
        select(Project).where(Project.id == project_id, Project.user_id == user_id)
    )


class ProjectNotFound(LookupError):
    """The project does not exist or belongs to another user."""


class ProjectArchived(ValueError):
    """The project is archived and cannot receive tasks."""


async def ensure_assignable(
    session: AsyncSession, user_id: int, project_id: int
) -> Project:
    """The user's active project that a task may be linked to.

    Raises ProjectNotFound (missing / foreign) or ProjectArchived.
    """
    project = await get_user_project(session, user_id, project_id)
    if project is None:
        raise ProjectNotFound(project_id)
    if project.status == ProjectStatus.ARCHIVED:
        raise ProjectArchived(project_id)
    return project


async def list_user_projects(
    session: AsyncSession,
    user_id: int,
    status: ProjectStatus | None = None,
    limit: int = 100,
    offset: int = 0,
) -> list[Project]:
    query = select(Project).where(Project.user_id == user_id)
    if status is not None:
        query = query.where(Project.status == status)
    result = await session.scalars(
        query.order_by(Project.id).limit(limit).offset(offset)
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
    """Apply a partial update (only the fields present in `fields`).

    Archiving only blocks linking *new* tasks (see ensure_assignable); tasks
    already in the project keep their project_id and stay editable."""
    for name, value in fields.items():
        setattr(project, name, value)


async def delete_project(session: AsyncSession, project: Project) -> None:
    """Delete a project (its tasks are kept, project_id becomes NULL). No commit."""
    await session.delete(project)
