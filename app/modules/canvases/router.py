from fastapi import APIRouter, Depends
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_session
from app.core.dependencies import get_current_user
from app.core.errors import ApiError
from app.modules.canvases import service as canvas_service
from app.modules.canvases.schemas import (
    CANVASES_MAX,
    CONNECTORS_MAX,
    ITEMS_MAX,
    CanvasChanges,
    CanvasChangesResult,
    CanvasCreate,
    CanvasDetail,
    CanvasRead,
    CanvasUpdate,
)
from app.modules.tasks import service as task_service
from app.modules.users.models import User
from app.schemas.common import PathId

router = APIRouter(prefix="/canvases", tags=["canvases"])

# Service errors and the HTTP answer for each: status, message, code (None:
# the status's own).
_HTTP: dict[type[Exception], tuple[int, str, str | None]] = {
    canvas_service.CanvasNotFound: (404, "Canvas not found", None),
    task_service.TaskNotFound: (404, "Task not found", None),
    canvas_service.ProjectNotFound: (404, "Project not found", "project_not_found"),
    canvas_service.TooManyCanvases: (
        409,
        f"You can have at most {CANVASES_MAX} canvases: delete one to make another",
        "canvas_limit",
    ),
    canvas_service.TooManyItems: (
        409,
        f"A canvas can hold at most {ITEMS_MAX} items",
        "canvas_items_limit",
    ),
    canvas_service.TooManyConnectors: (
        409,
        f"A canvas can hold at most {CONNECTORS_MAX} connectors",
        "canvas_connectors_limit",
    ),
    canvas_service.TaskAlreadyOnCanvas: (
        409,
        "This task is already on the canvas",
        "task_already_on_canvas",
    ),
    canvas_service.ClientIdTaken: (
        409,
        "This client_id belongs to another item of the canvas",
        "client_id_taken",
    ),
}
_ERRORS: tuple[type[Exception], ...] = (*_HTTP, canvas_service.InvalidItem)


def _http_error(e: Exception) -> ApiError:
    if isinstance(e, canvas_service.SectionsTooDeep):
        return ApiError(422, str(e), code="section_nesting")
    if isinstance(e, canvas_service.InvalidItem):
        return ApiError(422, str(e))
    status, message, code = _HTTP[type(e)]
    return ApiError(status, message, code=code)


@router.get("", response_model=list[CanvasRead])
async def list_canvases(
    session: AsyncSession = Depends(get_session),
    current_user: User = Depends(get_current_user),
):
    """The user's canvases, last changed first, each with items_count and a
    preview of where its items lie."""
    return await canvas_service.list_canvases(session, current_user.id)


@router.post("", response_model=CanvasRead, status_code=201)
async def create_canvas(
    data: CanvasCreate,
    session: AsyncSession = Depends(get_session),
    current_user: User = Depends(get_current_user),
):
    try:
        canvas = await canvas_service.create_canvas(
            session, current_user.id, data.name, data.description
        )
    except canvas_service.TooManyCanvases as e:
        raise _http_error(e) from e
    await session.commit()
    return canvas


@router.get("/{canvas_id}", response_model=CanvasDetail)
async def get_canvas(
    canvas_id: PathId,
    session: AsyncSession = Depends(get_session),
    current_user: User = Depends(get_current_user),
):
    """Everything the editor draws: the canvas, its items by layer, its
    connectors and the task of every card."""
    try:
        return await canvas_service.get_canvas(session, current_user.id, canvas_id)
    except canvas_service.CanvasNotFound as e:
        raise _http_error(e) from e


@router.patch("/{canvas_id}", response_model=CanvasRead)
async def update_canvas(
    canvas_id: PathId,
    data: CanvasUpdate,
    session: AsyncSession = Depends(get_session),
    current_user: User = Depends(get_current_user),
):
    try:
        canvas = await canvas_service.update_canvas(
            session, current_user.id, canvas_id, data.model_dump(exclude_unset=True)
        )
    except canvas_service.CanvasNotFound as e:
        raise _http_error(e) from e
    await session.commit()
    return canvas


@router.delete("/{canvas_id}", status_code=204)
async def delete_canvas(
    canvas_id: PathId,
    session: AsyncSession = Depends(get_session),
    current_user: User = Depends(get_current_user),
):
    """Deletes the canvas with its items and connectors; the tasks stay."""
    try:
        await canvas_service.delete_canvas(session, current_user.id, canvas_id)
    except canvas_service.CanvasNotFound as e:
        raise _http_error(e) from e
    await session.commit()


@router.post("/{canvas_id}/duplicate", response_model=CanvasRead, status_code=201)
async def duplicate_canvas(
    canvas_id: PathId,
    session: AsyncSession = Depends(get_session),
    current_user: User = Depends(get_current_user),
):
    """A new canvas "<name> (copy)" with a copy of every item and connector."""
    try:
        canvas = await canvas_service.duplicate_canvas(session, current_user.id, canvas_id)
    except (canvas_service.CanvasNotFound, canvas_service.TooManyCanvases) as e:
        raise _http_error(e) from e
    await session.commit()
    return canvas


@router.post("/{canvas_id}/changes", response_model=CanvasChangesResult)
async def apply_changes(
    canvas_id: PathId,
    data: CanvasChanges,
    session: AsyncSession = Depends(get_session),
    current_user: User = Depends(get_current_user),
):
    """A batch of item changes, saved all or nothing: deletes, then creates,
    then updates (a card removed and put back in one batch stays). A create
    whose client_id is already on the canvas returns that item and changes
    nothing, so a repeated batch is safe. An update of an item no longer on
    the canvas is skipped (its id is in `skipped`); a delete of one does
    nothing. Items are task cards and sections; parent_client_id or
    parent_id puts an item in a section, null takes it out. Connectors come
    after the items: a line's ends are items of this canvas, by id or by
    client_id (also items created in the batch); a line with an end not on
    the canvas is not saved and its client_id is in `dropped_connectors`."""
    try:
        result = await canvas_service.apply_changes(
            session, current_user.id, canvas_id, data.items, data.connectors
        )
    except _ERRORS as e:
        raise _http_error(e) from e
    await session.commit()
    return result
