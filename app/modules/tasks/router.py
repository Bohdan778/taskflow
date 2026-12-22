from typing import Annotated
from urllib.parse import quote

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response
from fastapi.responses import StreamingResponse
from sqlalchemy.ext.asyncio import AsyncSession

from app.core import rate_limit
from app.core.database import get_session
from app.core.dependencies import get_current_user
from app.core.errors import ApiError
from app.modules.projects import service as project_service
from app.modules.tasks import files
from app.modules.tasks import service as task_service
from app.modules.tasks.schemas import (
    AttachmentRead,
    TaskCreate,
    TaskListQuery,
    TaskRead,
    TaskReorder,
    TaskStatusUpdate,
    TaskUpdate,
)
from app.modules.users.models import User
from app.schemas.common import PathId

router = APIRouter(prefix="/tasks", tags=["tasks"])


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
    except task_service.TooManyTasks as e:
        raise ApiError(409, str(e), code="tasks_limit") from e
    except task_service.NoRoomAtEnd as e:
        raise HTTPException(status_code=409, detail=str(e)) from e
    await session.commit()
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
    tasks, total = await task_service.list_user_tasks(session, current_user.id, params)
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
    return task


@router.get("/{task_id}", response_model=TaskRead)
async def get_task(
    task_id: PathId,
    session: AsyncSession = Depends(get_session),
    current_user: User = Depends(get_current_user),
):
    try:
        return await task_service.get_task(session, current_user.id, task_id)
    except task_service.TaskNotFound as e:
        raise HTTPException(status_code=404, detail="Task not found") from e


@router.patch("/{task_id}", response_model=TaskRead)
async def update_task(
    task_id: PathId,
    data: TaskUpdate,
    session: AsyncSession = Depends(get_session),
    current_user: User = Depends(get_current_user),
):
    try:
        task = await task_service.update_task(
            session, current_user.id, task_id, data.model_dump(exclude_unset=True)
        )
    except task_service.TaskNotFound as e:
        raise HTTPException(status_code=404, detail="Task not found") from e
    except task_service.InvalidTaskRange as e:
        raise HTTPException(status_code=422, detail=str(e)) from e
    except _PROJECT_ERRORS as e:
        raise _project_error(e) from e
    await session.commit()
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
        task = await task_service.set_status(session, current_user.id, task_id, data.status)
    except task_service.TaskNotFound as e:
        raise HTTPException(status_code=404, detail="Task not found") from e
    await session.commit()
    return task


@router.delete("/{task_id}", status_code=204)
async def delete_task(
    task_id: PathId,
    session: AsyncSession = Depends(get_session),
    current_user: User = Depends(get_current_user),
):
    try:
        await task_service.delete_task(session, current_user.id, task_id)
    except task_service.TaskNotFound as e:
        raise HTTPException(status_code=404, detail="Task not found") from e
    await session.commit()


_TASK_NOT_FOUND = HTTPException(status_code=404, detail="Task not found")
_ATTACHMENT_NOT_FOUND = HTTPException(status_code=404, detail="Attachment not found")
_TOO_LARGE = HTTPException(
    status_code=413, detail=f"The file is bigger than {files.MAX_SIZE // (1024 * 1024)} MB"
)


async def _read_body(request: Request, limit: int) -> bytes:
    """The request body, refused with 413 as soon as it is known to be over
    limit bytes: from Content-Length before reading, else while reading."""
    declared = request.headers.get("content-length")
    if declared is not None and declared.isdigit() and int(declared) > limit:
        raise _TOO_LARGE
    data = bytearray()
    async for chunk in request.stream():
        data += chunk
        if len(data) > limit:
            raise _TOO_LARGE
    return bytes(data)


@router.get("/{task_id}/attachments", response_model=list[AttachmentRead])
async def list_attachments(
    task_id: PathId,
    session: AsyncSession = Depends(get_session),
    current_user: User = Depends(get_current_user),
):
    """The task's files, oldest first."""
    try:
        return await task_service.list_attachments(session, current_user.id, task_id)
    except task_service.TaskNotFound as e:
        raise _TASK_NOT_FOUND from e


@router.post(
    "/{task_id}/attachments",
    response_model=AttachmentRead,
    status_code=201,
    responses=rate_limit.TOO_MANY_REQUESTS,
    openapi_extra={
        "requestBody": {
            "required": True,
            "content": {
                "application/octet-stream": {"schema": {"type": "string", "format": "binary"}}
            },
        }
    },
)
async def upload_attachment(
    task_id: PathId,
    request: Request,
    filename: Annotated[str, Query(min_length=1, max_length=1024)],
    session: AsyncSession = Depends(get_session),
    current_user: User = Depends(get_current_user),
):
    """Attach a file: the body is the file's bytes, ?filename= its name.
    Office documents (Word, Excel, PowerPoint, OpenDocument), PDF, RTF,
    text (txt, csv, md) and images (png, jpg, gif, webp), up to 10 MB, at
    most 20 per task. The server checks the content against the extension
    (422 if it is not a valid file of that type, or has macros, embedded
    objects or links that run a program or fetch another file); 413 if too
    big, 409 if the task has 20 files already or all the user's files
    together would go over their quota (500 MB by default); 429 after too
    many uploads in an hour."""
    # Counted before the body is read: each upload holds up to 10 MB in memory.
    await rate_limit.hit((rate_limit.upload_per_user(), str(current_user.id)))
    body = await _read_body(request, files.MAX_SIZE)
    try:
        attachment = await task_service.add_attachment(
            session, current_user.id, task_id, filename, body
        )
    except task_service.TaskNotFound as e:
        raise _TASK_NOT_FOUND from e
    except files.InvalidFile as e:
        raise HTTPException(status_code=422, detail=str(e)) from e
    except (task_service.TooManyAttachments, task_service.AttachmentQuotaExceeded) as e:
        raise HTTPException(status_code=409, detail=str(e)) from e
    await session.commit()
    return attachment


def _content_disposition(filename: str) -> str:
    """attachment, with an ASCII fallback name and the real one (RFC 6266)."""
    ascii_name = filename.encode("ascii", "replace").decode().replace('"', "_").replace("?", "_")
    return f"attachment; filename=\"{ascii_name}\"; filename*=UTF-8''{quote(filename, safe='')}"


@router.get(
    "/{task_id}/attachments/{attachment_id}/download",
    response_class=Response,
    responses={
        200: {
            "content": {
                "application/octet-stream": {"schema": {"type": "string", "format": "binary"}}
            }
        }
    },
)
async def download_attachment(
    task_id: PathId,
    attachment_id: PathId,
    session: AsyncSession = Depends(get_session),
    current_user: User = Depends(get_current_user),
):
    """The file's bytes, always as a download (Content-Disposition:
    attachment), never shown in the API's own origin: nosniff and a
    sandboxing Content-Security-Policy as well. Sent as it is read from the
    database, a chunk at a time (#329), with its Content-Length."""
    try:
        attachment = await task_service.get_attachment(
            session, current_user.id, task_id, attachment_id
        )
    except task_service.TaskNotFound as e:
        raise _TASK_NOT_FOUND from e
    except task_service.AttachmentNotFound as e:
        raise _ATTACHMENT_NOT_FOUND from e
    headers = {
        "Content-Length": str(attachment.size),
        "Content-Disposition": _content_disposition(attachment.filename),
        "X-Content-Type-Options": "nosniff",
        "Content-Security-Policy": "default-src 'none'; sandbox",
        "Cache-Control": "private, no-store",
    }
    media_type, attachment_id, size = attachment.content_type, attachment.id, attachment.size
    # The checks are done: end their transaction, so the connection goes back
    # to the pool before the first chunk is read. It expires the attachment,
    # so everything needed of it is read above.
    await session.rollback()
    return StreamingResponse(
        task_service.attachment_chunks(session, attachment_id, size),
        media_type=media_type,
        headers=headers,
    )


@router.delete("/{task_id}/attachments/{attachment_id}", status_code=204)
async def delete_attachment(
    task_id: PathId,
    attachment_id: PathId,
    session: AsyncSession = Depends(get_session),
    current_user: User = Depends(get_current_user),
):
    try:
        await task_service.delete_attachment(session, current_user.id, task_id, attachment_id)
    except task_service.TaskNotFound as e:
        raise _TASK_NOT_FOUND from e
    except task_service.AttachmentNotFound as e:
        raise _ATTACHMENT_NOT_FOUND from e
    await session.commit()
