"""Project business logic. Every lookup is scoped to the owning user."""

from sqlalchemy import Text, cast, func, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from app.modules.canvases.models import CanvasItem, CanvasItemKind
from app.modules.projects.models import Project, ProjectStatus


async def get_user_project(session: AsyncSession, user_id: int, project_id: int) -> Project | None:
    """The project, or None if it does not exist or belongs to someone else."""
    return await session.scalar(
        select(Project).where(Project.id == project_id, Project.user_id == user_id)
    )


class ProjectNotFound(LookupError):
    """The project does not exist or belongs to another user."""


class ProjectArchived(ValueError):
    """The project is archived and cannot receive tasks."""


async def ensure_assignable(session: AsyncSession, user_id: int, project_id: int) -> Project:
    """The user's active project that a task may be linked to.

    Raises ProjectNotFound (missing / foreign) or ProjectArchived.

    The project's row is locked FOR SHARE until the transaction ends, so it
    stays as checked until the task is saved: a DELETE or an archive in
    progress finishes first and is seen here, or waits for the task (#81).
    FOR SHARE, not FOR KEY SHARE, because an archive (an UPDATE of a non-key
    column) does not conflict with FOR KEY SHARE.

    Do not make it stronger: creating a task takes it before the board lock,
    PATCH /tasks after, and that is free of deadlocks only because FOR SHARE
    does not conflict with itself. A PATCH of the project (even a rename)
    waits for such a task to be saved.
    """
    project = await session.scalar(
        select(Project)
        .where(Project.id == project_id, Project.user_id == user_id)
        .with_for_update(read=True)
        # A project already loaded into the session would otherwise come
        # back with its old values, and the status check below would miss
        # an archive this locking read has waited for.
        .execution_options(populate_existing=True)
    )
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
    result = await session.scalars(query.order_by(Project.id).limit(limit).offset(offset))
    return list(result)


async def create_project(session: AsyncSession, user_id: int, **fields) -> Project:
    """Add a project. Does not commit."""
    project = Project(user_id=user_id, **fields)
    session.add(project)
    await session.flush()
    await session.refresh(project)  # load server-generated timestamps
    return project


async def update_project(
    session: AsyncSession, user_id: int, project_id: int, fields: dict
) -> Project:
    """PATCH /projects/{id}: apply a partial update (only the fields present
    in `fields`). Raises ProjectNotFound. Does not commit; returns the
    project as it will be saved, reloaded before the commit (#81).

    The row is locked FOR NO KEY UPDATE (the lock its UPDATE takes anyway)
    before it is read: a DELETE in progress finishes first and the project
    is not found, or waits until this change commits.

    Archiving only blocks linking *new* tasks (see ensure_assignable); tasks
    already in the project keep their project_id and stay editable."""
    project = await session.scalar(
        select(Project)
        .where(Project.id == project_id, Project.user_id == user_id)
        .with_for_update(key_share=True)
    )
    if project is None:
        raise ProjectNotFound(project_id)
    for name, value in fields.items():
        setattr(project, name, value)
    await session.flush()
    if "name" in fields:
        await _rename_sections(session, project)
    await session.refresh(project)  # load the database-computed updated_at
    return project


async def _rename_sections(session: AsyncSession, project: Project) -> None:
    """Every canvas section of the project takes its new name (#219, spec
    7): the name stays in the section's data, so the section keeps it once
    the project is deleted and becomes a plain section.

    The sections are locked in id order first, as a canvas batch locks the
    items it updates, so the two never lock two rows in opposite orders."""
    await session.execute(
        select(CanvasItem.id)
        .where(
            CanvasItem.project_id == project.id,
            CanvasItem.kind == CanvasItemKind.SECTION,
        )
        .order_by(CanvasItem.id)
        .with_for_update(key_share=True)
    )
    await session.execute(
        update(CanvasItem)
        .where(
            CanvasItem.project_id == project.id,
            CanvasItem.kind == CanvasItemKind.SECTION,
            CanvasItem.data["name"].astext != project.name,
        )
        .values(
            data=CanvasItem.data.op("||")(func.jsonb_build_object("name", cast(project.name, Text)))
        )
        .execution_options(synchronize_session=False)
    )


async def delete_project(session: AsyncSession, project: Project) -> None:
    """Delete a project (its tasks are kept, project_id becomes NULL). No commit."""
    await session.delete(project)
