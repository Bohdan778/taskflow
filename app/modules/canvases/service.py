"""Canvas business logic (#215, docs/canvas/spec.md sections 8-9). Every
lookup is scoped to the owning user.

Locks, always taken in this order, so no two of them wait on each other in a
cycle:
1. CANVASES_LOCK (advisory, per user): creating and duplicating a canvas, so
   two of them at once cannot both pass the CANVASES_MAX check.
2. The canvas row: FOR NO KEY UPDATE by a batch of changes (apply_changes),
   so the batches of one canvas run one after another and each sees the
   items the others committed (ITEMS_MAX, one card per task); FOR SHARE by
   a duplicate, so it copies no half-applied batch.
3. Project rows of the batch's new project sections, FOR SHARE, before the
   batch locks or deletes any item: a project being deleted is gone first
   (a 404) or waits for the batch, and a rename (FOR NO KEY UPDATE) waits
   for the batch's new sections or is seen first, so they get its new
   name. Whichever waits holds no lock the other needs at that point.
4. Task rows of the batch's new cards, FOR KEY SHARE (_lock_touched, then
   task_service.ensure_all_linkable): a task being deleted is either gone
   when its card is written or waits for it (#81).
5. Every existing item the batch touches, FOR NO KEY UPDATE in id order,
   before it writes anything (_lock_touched): those it deletes or updates,
   the ends of its new connectors and of the connectors it updates or
   deletes (#221). A task being deleted takes its card and then the card's
   lines (the cascade); with the card held here, it waits for the whole
   batch, and with the card taken first, the batch waits holding no row
   the delete needs, then finds the card gone (its new lines are dropped).
   Deleting before these locks would let the batch hold a line the task's
   cascade waits on while it waits on the task's card.
6. Connector rows the batch updates or deletes, FOR NO KEY UPDATE in id
   order (_lock_touched).
Deleting a task takes the task row and then its cards (the cascade), never a
canvas row, so it cannot close a cycle with a batch either: a task has one
card per canvas, so it never waits on a second item the batch holds. Renaming
or deleting a project takes the project row and then its sections in id
order, as step 5 does."""

import uuid
from collections.abc import Sequence
from dataclasses import dataclass, field
from typing import Any

from pydantic import ValidationError
from sqlalchemy import and_, delete, func, insert, literal, or_, select, text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import CHECK_VIOLATION, UNIQUE_VIOLATION, violates
from app.modules.canvases.models import (
    DATA_MAX_BYTES,
    ITEM_DATA_SIZE,
    NAME_MAX,
    UNIQUE_CONNECTOR_CLIENT_ID,
    UNIQUE_ITEM_CLIENT_ID,
    UNIQUE_TASK,
    Canvas,
    CanvasConnector,
    CanvasItem,
    CanvasItemKind,
)
from app.modules.canvases.schemas import (
    CANVASES_MAX,
    CARD_MAX_WIDTH,
    CARD_MIN_HEIGHT,
    CARD_MIN_WIDTH,
    CONNECTORS_MAX,
    ITEMS_MAX,
    NOTE_MAX_WIDTH,
    NOTE_MIN_SIZE,
    PREVIEW_MAX,
    SECTION_MIN_HEIGHT,
    SECTION_MIN_WIDTH,
    SHAPE_MIN_SIZE,
    ConnectorChanges,
    DrawingData,
    ItemChanges,
    ItemCreate,
    ItemUpdate,
    NoteData,
    SectionData,
    SectionItemCreate,
    ShapeData,
    TaskCardData,
    TaskItemCreate,
    TextData,
)
from app.modules.projects.models import Project
from app.modules.tasks import service as task_service
from app.modules.tasks.models import Task

# Advisory lock class id of a user's canvases: pg_advisory_xact_lock(CANVASES_LOCK, user_id).
CANVASES_LOCK = 215
COPY_SUFFIX = " (copy)"


class CanvasNotFound(LookupError):
    """The canvas does not exist or belongs to another user."""


class TooManyCanvases(ValueError):
    """The user already has CANVASES_MAX canvases."""


class TooManyItems(ValueError):
    """The batch would leave more than ITEMS_MAX items on the canvas."""


class TaskAlreadyOnCanvas(ValueError):
    """A card of this task is already on the canvas (or twice in the batch)."""


class TooManyConnectors(ValueError):
    """The batch would leave more than CONNECTORS_MAX connectors on the canvas."""


class ClientIdTaken(ValueError):
    """The client_id belongs to an item that is not this one: of another
    kind or task (a client bug, not a repeat), or saved by another writer
    while the batch ran."""


class ProjectNotFound(LookupError):
    """A project section names a project that is not the user's."""


class InvalidItem(ValueError):
    """An update leaves an item that its kind does not allow (a card too
    narrow, data a card does not keep), or puts an item in something that
    is not a section, or sections deeper than spec 6.3 allows."""


class SectionsTooDeep(InvalidItem):
    """The batch nests sections three deep (spec 6.3), or a section in a
    section of its own. A stale batch can do it: another tab nested the
    sections meanwhile, so the client may drop its section moves and send
    the rest."""


class InvalidConnector(InvalidItem):
    """A connector with the same item at both ends."""


NESTING = "Sections nest at most two deep: a section can lie in a section that lies in none"


@dataclass
class CanvasSummary:
    """A canvas as schemas.CanvasRead shows it."""

    id: int
    name: str
    description: str | None
    created_at: Any
    updated_at: Any
    items_count: int = 0
    preview: list[Any] = field(default_factory=list)


@dataclass
class CanvasContent:
    canvas: Canvas
    items: list[CanvasItem]
    connectors: list[CanvasConnector]
    tasks: list[Task]


@dataclass
class ChangesResult:
    items: list[CanvasItem]
    ids: dict[uuid.UUID, int]
    skipped: list[int]
    connectors: list[CanvasConnector] = field(default_factory=list)
    connector_ids: dict[uuid.UUID, int] = field(default_factory=dict)
    skipped_connectors: list[int] = field(default_factory=list)
    dropped_connectors: list[uuid.UUID] = field(default_factory=list)


async def _lock_user_canvases(session: AsyncSession, user_id: int) -> None:
    await session.execute(select(func.pg_advisory_xact_lock(CANVASES_LOCK, user_id)))


async def _user_canvas(
    session: AsyncSession, user_id: int, canvas_id: int, *, lock: str | None = None
) -> Canvas:
    """The user's canvas; lock "update" takes its row FOR NO KEY UPDATE,
    "share" FOR SHARE, until the transaction ends. A DELETE in progress
    finishes first and the canvas is not found. Raises CanvasNotFound."""
    query = select(Canvas).where(Canvas.id == canvas_id, Canvas.user_id == user_id)
    if lock == "update":
        query = query.with_for_update(key_share=True)
    elif lock == "share":
        query = query.with_for_update(read=True)
    canvas = await session.scalar(query.execution_options(populate_existing=True))
    if canvas is None:
        raise CanvasNotFound(canvas_id)
    return canvas


def _shown_items(user_id: int):
    """Items whose task, if any, is the user's and visible, for a query that
    outer-joins Task on the item's task_id. A card written past the API for
    someone else's task is shown, counted, changed and copied nowhere: the
    list, GET, a batch's repeats and updates and a duplicate skip it (a
    delete of it, on the user's own canvas, still removes it)."""
    return or_(
        CanvasItem.task_id.is_(None),
        and_(Task.user_id == user_id, task_service.visible_tasks()),
    )


def _shown_connectors(user_id: int, canvas_id: int):
    """Connectors whose both ends are items of the canvas the user is shown
    (_shown_items): a line to a card written past the API for someone
    else's task is shown, changed and repeated nowhere."""
    shown = (
        select(CanvasItem.id)
        .outerjoin(Task, Task.id == CanvasItem.task_id)
        .where(CanvasItem.canvas_id == canvas_id, _shown_items(user_id))
    )
    return and_(
        CanvasConnector.canvas_id == canvas_id,
        CanvasConnector.source_id.in_(shown),
        CanvasConnector.target_id.in_(shown),
    )


async def _summaries(
    session: AsyncSession, user_id: int, canvases: Sequence[Canvas]
) -> list[CanvasSummary]:
    """Each canvas with its item count and its preview: the PREVIEW_MAX
    lowest items (by layer, then id)."""
    by_id = {
        c.id: CanvasSummary(c.id, c.name, c.description, c.created_at, c.updated_at)
        for c in canvases
    }
    if not by_id:
        return []
    ranked = (
        select(
            CanvasItem.canvas_id,
            CanvasItem.kind,
            CanvasItem.x,
            CanvasItem.y,
            CanvasItem.width,
            CanvasItem.height,
            func.row_number()
            .over(partition_by=CanvasItem.canvas_id, order_by=(CanvasItem.z, CanvasItem.id))
            .label("rank"),
            func.count().over(partition_by=CanvasItem.canvas_id).label("total"),
        )
        .outerjoin(Task, Task.id == CanvasItem.task_id)
        .where(CanvasItem.canvas_id.in_(by_id), _shown_items(user_id))
        .subquery()
    )
    rows = await session.execute(
        select(ranked)
        .where(ranked.c.rank <= PREVIEW_MAX)
        .order_by(ranked.c.canvas_id, ranked.c.rank)
    )
    for row in rows:
        summary = by_id[row.canvas_id]
        summary.items_count = row.total
        summary.preview.append(row)
    return [by_id[c.id] for c in canvases]


async def list_canvases(session: AsyncSession, user_id: int) -> list[CanvasSummary]:
    """GET /canvases: the user's canvases, last changed first."""
    canvases = await session.scalars(
        select(Canvas)
        .where(Canvas.user_id == user_id)
        .order_by(Canvas.updated_at.desc(), Canvas.id.desc())
    )
    return await _summaries(session, user_id, list(canvases))


async def _check_room_for_canvas(session: AsyncSession, user_id: int) -> None:
    count = await session.scalar(
        select(func.count()).select_from(Canvas).where(Canvas.user_id == user_id)
    )
    if (count or 0) >= CANVASES_MAX:
        raise TooManyCanvases(user_id)


async def create_canvas(
    session: AsyncSession, user_id: int, name: str, description: str | None
) -> CanvasSummary:
    """POST /canvases. Raises TooManyCanvases. Does not commit."""
    await _lock_user_canvases(session, user_id)
    await _check_room_for_canvas(session, user_id)
    canvas = Canvas(user_id=user_id, name=name, description=description)
    session.add(canvas)
    await session.flush()
    await session.refresh(canvas)
    return (await _summaries(session, user_id, [canvas]))[0]


async def get_summary(session: AsyncSession, user_id: int, canvas_id: int) -> CanvasSummary:
    """One canvas as the list shows it. Raises CanvasNotFound."""
    canvas = await _user_canvas(session, user_id, canvas_id)
    return (await _summaries(session, user_id, [canvas]))[0]


async def update_canvas(
    session: AsyncSession, user_id: int, canvas_id: int, fields: dict[str, Any]
) -> CanvasSummary:
    """PATCH /canvases/{id}: name, description. The row is locked first, so a
    DELETE in progress ends in CanvasNotFound, not in an UPDATE of nothing.
    Does not commit."""
    canvas = await _user_canvas(session, user_id, canvas_id, lock="update")
    for key, value in fields.items():
        setattr(canvas, key, value)
    await session.flush()
    await session.refresh(canvas)
    return (await _summaries(session, user_id, [canvas]))[0]


async def delete_canvas(session: AsyncSession, user_id: int, canvas_id: int) -> None:
    """DELETE /canvases/{id}: its items and connectors go with it, the tasks
    stay. Raises CanvasNotFound. Does not commit."""
    await _user_canvas(session, user_id, canvas_id, lock="update")
    await session.execute(delete(Canvas).where(Canvas.id == canvas_id))


def _copy_name(name: str) -> str:
    return name[: NAME_MAX - len(COPY_SUFFIX)].rstrip() + COPY_SUFFIX


async def duplicate_canvas(session: AsyncSession, user_id: int, canvas_id: int) -> CanvasSummary:
    """POST /canvases/{id}/duplicate: a new canvas "<name> (copy)" with a
    copy of every item and connector. Copies keep their client_id (unique
    per canvas), which is how sections and connector ends find their copies.
    Raises CanvasNotFound, TooManyCanvases. Does not commit."""
    await _lock_user_canvases(session, user_id)
    source = await _user_canvas(session, user_id, canvas_id, lock="share")
    await _check_room_for_canvas(session, user_id)
    # The tasks of the cards, as ensure_linkable locks them: a task being
    # deleted is gone (and so is its card) before the copy reads the items,
    # or waits until the copy is saved. Without it the copy could insert a
    # card of a task deleted meanwhile and fail its foreign key check (#81).
    await session.execute(
        select(Task.id)
        .join(CanvasItem, CanvasItem.task_id == Task.id)
        .where(CanvasItem.canvas_id == source.id, Task.user_id == user_id)
        .with_for_update(of=Task, read=True, key_share=True)
    )
    copy = Canvas(user_id=user_id, name=_copy_name(source.name), description=source.description)
    session.add(copy)
    await session.flush()
    # Every column but the ids, the canvas, parent_id (set below) and the
    # timestamps (new ones).
    columns = (
        "kind",
        "task_id",
        "project_id",
        "client_id",
        "x",
        "y",
        "width",
        "height",
        "z",
        "data",
    )
    await session.execute(
        insert(CanvasItem).from_select(
            ("canvas_id", *columns),
            select(
                literal(copy.id).label("canvas_id"),
                *(getattr(CanvasItem, c) for c in columns),
            )
            .outerjoin(Task, Task.id == CanvasItem.task_id)
            .where(CanvasItem.canvas_id == source.id, _shown_items(user_id)),
        )
    )
    params = {"source": source.id, "copy": copy.id}
    # Sections: each copy's parent is the copy of the original's parent.
    await session.execute(
        text(
            "UPDATE canvas_items AS item SET parent_id = new_parent.id "
            "FROM canvas_items AS original "
            "JOIN canvas_items AS old_parent ON old_parent.id = original.parent_id "
            "JOIN canvas_items AS new_parent "
            "  ON new_parent.canvas_id = :copy AND new_parent.client_id = old_parent.client_id "
            "WHERE item.canvas_id = :copy AND original.canvas_id = :source "
            "  AND original.client_id = item.client_id"
        ),
        params,
    )
    await session.execute(
        text(
            "INSERT INTO canvas_connectors (canvas_id, client_id, source_id, target_id, data) "
            "SELECT :copy, c.client_id, new_source.id, new_target.id, c.data "
            "FROM canvas_connectors AS c "
            "JOIN canvas_items AS old_source ON old_source.id = c.source_id "
            "JOIN canvas_items AS old_target ON old_target.id = c.target_id "
            "JOIN canvas_items AS new_source "
            "  ON new_source.canvas_id = :copy AND new_source.client_id = old_source.client_id "
            "JOIN canvas_items AS new_target "
            "  ON new_target.canvas_id = :copy AND new_target.client_id = old_target.client_id "
            "WHERE c.canvas_id = :source"
        ),
        params,
    )
    await session.refresh(copy)
    return (await _summaries(session, user_id, [copy]))[0]


async def get_canvas(session: AsyncSession, user_id: int, canvas_id: int) -> CanvasContent:
    """GET /canvases/{id}: the canvas, its items by layer, its connectors and
    the task of each card. Raises CanvasNotFound."""
    canvas = await _user_canvas(session, user_id, canvas_id)
    items = await session.scalars(
        select(CanvasItem)
        .outerjoin(Task, Task.id == CanvasItem.task_id)
        .where(CanvasItem.canvas_id == canvas.id, _shown_items(user_id))
        .order_by(CanvasItem.z, CanvasItem.id)
    )
    connectors = await session.scalars(
        select(CanvasConnector)
        .where(_shown_connectors(user_id, canvas.id))
        .order_by(CanvasConnector.id)
    )
    tasks = await session.scalars(
        select(Task)
        .join(CanvasItem, CanvasItem.task_id == Task.id)
        .where(
            CanvasItem.canvas_id == canvas.id,
            Task.user_id == user_id,
            task_service.visible_tasks(),
        )
        .order_by(Task.id)
    )
    return CanvasContent(canvas, list(items), list(connectors), list(tasks))


def _check_item(item: CanvasItem) -> None:
    """What an item's kind allows, checked after an update."""
    if item.kind == CanvasItemKind.TASK:
        if not CARD_MIN_WIDTH <= item.width <= CARD_MAX_WIDTH:
            raise InvalidItem(
                f"A task card is {CARD_MIN_WIDTH} to {CARD_MAX_WIDTH} wide (item {item.id})"
            )
        if item.height < CARD_MIN_HEIGHT:
            raise InvalidItem(f"A task card is at least {CARD_MIN_HEIGHT} high (item {item.id})")
        try:
            TaskCardData.model_validate(item.data)
        except ValidationError as e:
            raise InvalidItem(f"A task card keeps no data (item {item.id})") from e
    elif item.kind == CanvasItemKind.SECTION:
        if item.width < SECTION_MIN_WIDTH or item.height < SECTION_MIN_HEIGHT:
            raise InvalidItem(
                f"A section is at least {SECTION_MIN_WIDTH} by {SECTION_MIN_HEIGHT} "
                f"(item {item.id})"
            )
        try:
            data = SectionData.model_validate(item.data).model_dump()
        except ValidationError as e:
            raise InvalidItem(
                f"A section keeps a name of 1 to 100 characters and collapsed (item {item.id})"
            ) from e
        if item.data != data:
            item.data = data  # the name stripped, collapsed filled in
    elif item.kind == CanvasItemKind.NOTE:
        if not NOTE_MIN_SIZE <= item.width <= NOTE_MAX_WIDTH or item.height < NOTE_MIN_SIZE:
            raise InvalidItem(
                f"A note is {NOTE_MIN_SIZE} to {NOTE_MAX_WIDTH} wide and at least "
                f"{NOTE_MIN_SIZE} high (item {item.id})"
            )
        _check_data(item, NoteData, "A note keeps a text of up to 2000 characters and a color")
    elif item.kind == CanvasItemKind.TEXT:
        _check_data(
            item, TextData, "A text keeps a text of up to 2000 characters, a size, bold and a color"
        )
    elif item.kind == CanvasItemKind.SHAPE:
        if item.width < SHAPE_MIN_SIZE or item.height < SHAPE_MIN_SIZE:
            raise InvalidItem(
                f"A shape is at least {SHAPE_MIN_SIZE} by {SHAPE_MIN_SIZE} (item {item.id})"
            )
        _check_data(
            item,
            ShapeData,
            "A shape keeps its kind, a fill, a border and a text of up to 2000 characters",
        )
    elif item.kind == CanvasItemKind.DRAWING:
        _check_data(
            item,
            DrawingData,
            "A drawing keeps 2 to 2000 points, a size and a color",
        )
        if not DrawingData.model_validate(item.data).fits(item.width, item.height):
            raise InvalidItem(
                f"Every point of a drawing lies within its width and height (item {item.id})"
            )


def _check_data(
    item: CanvasItem,
    schema: type[NoteData | TextData | ShapeData | DrawingData],
    what: str,
) -> None:
    """An updated note's, text's, shape's or drawing's data as its schema
    has it: defaults filled in, anything else a 422."""
    try:
        data = schema.model_validate(item.data).model_dump()
    except ValidationError as e:
        raise InvalidItem(f"{what} (item {item.id})") from e
    if item.data != data:
        item.data = data


async def _flush(session: AsyncSession) -> None:
    """Flush the batch's writes, turning the constraint violations a client
    can cause into the service's errors instead of a 500."""
    try:
        await session.flush()
    except IntegrityError as e:
        # A writer past the API (no canvas lock) saved the same task or
        # client_id while this batch waited on the unique index.
        if violates(e, UNIQUE_VIOLATION, UNIQUE_TASK):
            raise TaskAlreadyOnCanvas() from e
        if violates(e, UNIQUE_VIOLATION, UNIQUE_ITEM_CLIENT_ID) or violates(
            e, UNIQUE_VIOLATION, UNIQUE_CONNECTOR_CLIENT_ID
        ):
            raise ClientIdTaken() from e
        # schemas.ItemData measures data as JSON text, which Postgres's jsonb
        # text can still outgrow (numbers written out in full).
        if violates(e, CHECK_VIOLATION, ITEM_DATA_SIZE):
            raise InvalidItem(f"data must take at most {DATA_MAX_BYTES} bytes as JSON") from e
        raise


_PARENT_FIELDS = {"parent_id", "parent_client_id"}


async def _lock_projects(
    session: AsyncSession, user_id: int, changes: ItemChanges
) -> dict[int, str]:
    """The name of each project the batch's creates make a section of, the
    rows locked FOR SHARE in id order (order 3 of the module's locks).
    Raises ProjectNotFound for one that is not the user's."""
    wanted = sorted(
        {
            c.project_id
            for c in changes.create
            if isinstance(c, SectionItemCreate) and c.project_id is not None
        }
    )
    if not wanted:
        return {}
    rows = (
        await session.execute(
            select(Project.id, Project.name)
            .where(Project.id.in_(wanted), Project.user_id == user_id)
            .order_by(Project.id)
            .with_for_update(read=True)
        )
    ).all()
    names = {row.id: row.name for row in rows}
    missing = [p for p in wanted if p not in names]
    if missing:
        raise ProjectNotFound(missing[0])
    return names


async def _follow_project_names(
    session: AsyncSession, sections: list[CanvasItem], names: dict[int, str]
) -> None:
    """A project section's name is its project's (#219): whatever a create
    or an update sent, data.name is set back to it. A project's rename
    updates its sections itself (projects.service.update_project)."""
    sections = [s for s in sections if s.project_id is not None]
    unknown = {s.project_id for s in sections} - names.keys()
    if unknown:
        names = {
            **names,
            **{
                row.id: row.name
                for row in await session.execute(
                    select(Project.id, Project.name).where(Project.id.in_(unknown))
                )
            },
        }
    for s in sections:
        name = names.get(s.project_id)  # type: ignore[arg-type]
        if name is not None and s.data.get("name") != name:
            s.data = {**s.data, "name": name}


def _new_item(canvas: Canvas, c: ItemCreate) -> CanvasItem:
    """The row of a create, without its parent (set once every create of
    the batch has an id)."""
    return CanvasItem(
        canvas_id=canvas.id,
        **c.model_dump(exclude={"data", *_PARENT_FIELDS}),
        data=c.data.model_dump(),
    )


async def _create_items(
    session: AsyncSession, user_id: int, canvas: Canvas, changes: ItemChanges
) -> tuple[list[CanvasItem], list[tuple[CanvasItem, Any]], dict[uuid.UUID, int]]:
    """The batch's creates: a client_id already on the canvas is a repeat
    and gives back that item unchanged; the rest are new. Returns every
    item, each new item with the create that asked for it, and each item's
    id by client_id."""
    client_ids = [c.client_id for c in changes.create]
    existing = {
        item.client_id: item
        for item in await session.scalars(
            select(CanvasItem)
            .outerjoin(Task, Task.id == CanvasItem.task_id)
            .where(
                CanvasItem.canvas_id == canvas.id,
                CanvasItem.client_id.in_(client_ids),
                _shown_items(user_id),
            )
        )
    }
    for c in changes.create:
        same = existing.get(c.client_id)
        # A repeat is the same item: a client_id reused for something else
        # would otherwise answer 200 with an item the client did not ask for.
        task_id = c.task_id if isinstance(c, TaskItemCreate) else None
        if same is not None and (same.kind, same.task_id) != (c.kind, task_id):
            raise ClientIdTaken(c.client_id)
    new = [c for c in changes.create if c.client_id not in existing]
    task_ids = [c.task_id for c in new if isinstance(c, TaskItemCreate)]
    if len(set(task_ids)) != len(task_ids):
        raise TaskAlreadyOnCanvas(task_ids)
    # Ownership first (404), the rows locked in id order in one query; then
    # a card of the task already here is a 409.
    await task_service.ensure_all_linkable(session, user_id, task_ids)
    on_canvas = await session.scalar(
        select(CanvasItem.task_id)
        .where(CanvasItem.canvas_id == canvas.id, CanvasItem.task_id.in_(task_ids))
        .limit(1)
    )
    if on_canvas is not None:
        raise TaskAlreadyOnCanvas(on_canvas)
    created = [(_new_item(canvas, c), c) for c in new]
    session.add_all(item for item, _ in created)
    await _flush(session)
    items = [*existing.values(), *(item for item, _ in created)]
    return items, created, {item.client_id: item.id for item in items}


async def _update_items(
    session: AsyncSession, user_id: int, canvas: Canvas, updates: list[ItemUpdate]
) -> tuple[list[tuple[CanvasItem, ItemUpdate]], list[int], bool]:
    """The batch's updates: the items found, the ids skipped and whether any
    value changed (a repeat of the same values does not touch the item or
    move the canvas up the list). The rows are locked first: an item a task's
    delete is removing finishes going and lands in skipped, instead of an
    UPDATE that changes nothing."""
    found = {
        item.id: item
        for item in await session.scalars(
            select(CanvasItem)
            .outerjoin(Task, Task.id == CanvasItem.task_id)
            .where(
                CanvasItem.canvas_id == canvas.id,
                CanvasItem.id.in_([u.id for u in updates]),
                _shown_items(user_id),
            )
            # In id order, as a project's rename locks its sections, so the
            # two never lock two rows in opposite orders.
            .order_by(CanvasItem.id)
            .with_for_update(of=CanvasItem, key_share=True)
            .execution_options(populate_existing=True)
        )
    }
    updated, skipped, changed = [], [], False
    for change in updates:
        item = found.get(change.id)
        if item is None:
            skipped.append(change.id)
            continue
        fields = change.model_dump(exclude={"id", *_PARENT_FIELDS}, exclude_unset=True)
        for key, value in fields.items():
            if getattr(item, key) != value:
                setattr(item, key, value)
                changed = True
        _check_item(item)
        updated.append((item, change))
    return updated, skipped, changed


async def _set_parents(
    session: AsyncSession,
    user_id: int,
    canvas: Canvas,
    placed: list[tuple[CanvasItem, Any]],
) -> bool:
    """Puts each item in the section its change names, once every create of
    the batch has an id, then checks the nesting of spec 6.3 on the canvas
    as the whole batch leaves it, so the order of the changes does not
    matter. A parent not on the canvas (removed in another tab) leaves the
    item in no section, as removing a section does: a stale batch is saved,
    not refused forever. Returns whether a parent changed. Raises
    InvalidItem, and SectionsTooDeep for the nesting."""
    asked = [(item, c) for item, c in placed if c.parent_given()]
    if not asked:
        return False
    rows = (
        await session.execute(
            select(CanvasItem.id, CanvasItem.client_id, CanvasItem.kind)
            .outerjoin(Task, Task.id == CanvasItem.task_id)
            .where(CanvasItem.canvas_id == canvas.id, _shown_items(user_id))
        )
    ).all()
    by_id = {row.id: row for row in rows}
    by_client_id = {row.client_id: row for row in rows}
    changed = False
    for item, c in asked:
        parent = (
            by_client_id.get(c.parent_client_id)
            if c.parent_client_id is not None
            else by_id.get(c.parent_id)
            if c.parent_id is not None
            else None
        )
        if parent is not None and parent.kind != CanvasItemKind.SECTION:
            raise InvalidItem(f"Only a section can hold items (item {item.id})")
        if parent is not None and parent.id == item.id:
            raise InvalidItem(f"A section cannot lie in itself (item {item.id})")
        parent_id = parent.id if parent is not None else None
        if item.parent_id != parent_id:
            item.parent_id = parent_id
            changed = True
    await _flush(session)
    nesting = {
        row.id: row
        for row in await session.execute(
            select(CanvasItem.id, CanvasItem.kind, CanvasItem.parent_id).where(
                CanvasItem.canvas_id == canvas.id
            )
        )
    }
    holders = {
        row.parent_id
        for row in nesting.values()
        if row.kind == CanvasItemKind.SECTION and row.parent_id is not None
    }
    for item, _ in asked:
        if item.kind != CanvasItemKind.SECTION or item.parent_id is None:
            continue
        # Its section lies in another, or it holds sections itself: three deep.
        if nesting[item.parent_id].parent_id is not None or item.id in holders:
            raise SectionsTooDeep(f"{NESTING} (item {item.id})")
    return changed


async def _lock_touched(
    session: AsyncSession,
    user_id: int,
    canvas: Canvas,
    items: ItemChanges,
    connectors: ConnectorChanges,
) -> None:
    """Locks, before the batch writes anything, what it will touch (orders
    4 to 6 of the module's locks): the tasks of its new cards FOR KEY SHARE;
    every existing item of the canvas it deletes, updates or joins a line to
    or from, and the ends of the lines it updates or deletes, FOR NO KEY
    UPDATE; then those lines. Ids and client_ids not on the canvas lock
    nothing. Raises nothing: the checks come later."""
    task_ids = sorted({c.task_id for c in items.create if isinstance(c, TaskItemCreate)})
    if task_ids:
        await session.execute(
            select(Task.id)
            .where(Task.id.in_(task_ids), Task.user_id == user_id)
            .order_by(Task.id)
            .with_for_update(read=True, key_share=True)
        )
    line_ids = {*connectors.delete, *(u.id for u in connectors.update)}
    item_ids = {
        *items.delete,
        *(u.id for u in items.update),
        *(e for c in connectors.create for e in (c.source_id, c.target_id) if e is not None),
    }
    client_ids = {
        e
        for c in connectors.create
        for e in (c.source_client_id, c.target_client_id)
        if e is not None
    }
    touched = [CanvasItem.id.in_(item_ids), CanvasItem.client_id.in_(client_ids)]
    if line_ids:
        of_lines = (CanvasConnector.canvas_id == canvas.id, CanvasConnector.id.in_(line_ids))
        touched += [
            CanvasItem.id.in_(select(CanvasConnector.source_id).where(*of_lines)),
            CanvasItem.id.in_(select(CanvasConnector.target_id).where(*of_lines)),
        ]
    if item_ids or client_ids or line_ids:
        await session.execute(
            select(CanvasItem.id)
            .where(CanvasItem.canvas_id == canvas.id, or_(*touched))
            .order_by(CanvasItem.id)
            .with_for_update(key_share=True)
        )
    if line_ids:
        await session.execute(
            select(CanvasConnector.id)
            .where(CanvasConnector.canvas_id == canvas.id, CanvasConnector.id.in_(line_ids))
            .order_by(CanvasConnector.id)
            .with_for_update(key_share=True)
        )


async def apply_changes(
    session: AsyncSession,
    user_id: int,
    canvas_id: int,
    changes: ItemChanges,
    connectors: ConnectorChanges | None = None,
) -> ChangesResult:
    """POST /canvases/{id}/changes: deletes, then creates, then updates, all
    under the canvas lock. Deletes go first, so a batch that removes a card
    and puts its task back (an undo of the removal, merged into one batch)
    leaves the card on the canvas. Connectors come after the items
    (_apply_connectors), so a line can join items made in the same batch.
    Any error leaves the whole batch unsaved (the caller does not commit).
    A delete of an item not on the canvas does nothing; an update of one is
    skipped. Raises CanvasNotFound, TaskNotFound, ProjectNotFound,
    TaskAlreadyOnCanvas, ClientIdTaken, InvalidItem (InvalidConnector),
    TooManyItems, TooManyConnectors. Does not commit."""
    canvas = await _user_canvas(session, user_id, canvas_id, lock="update")
    project_names = await _lock_projects(session, user_id, changes)
    connectors = connectors or ConnectorChanges()
    await _lock_touched(session, user_id, canvas, changes, connectors)
    deleted: set[int] = set()
    if changes.delete:
        deleted = set(
            await session.scalars(
                delete(CanvasItem)
                .where(CanvasItem.canvas_id == canvas.id, CanvasItem.id.in_(changes.delete))
                .returning(CanvasItem.id)
            )
        )
    found, created, ids = await _create_items(session, user_id, canvas, changes)
    updated, skipped, changed = await _update_items(session, user_id, canvas, changes.update)
    await _follow_project_names(
        session,
        [
            item
            for item, c in [*created, *updated]
            if isinstance(c, SectionItemCreate) or "data" in c.model_fields_set
        ],
        project_names,
    )
    await _flush(session)
    if await _set_parents(session, user_id, canvas, [*created, *updated]):
        changed = True
    count = await session.scalar(
        select(func.count()).select_from(CanvasItem).where(CanvasItem.canvas_id == canvas.id)
    )
    if (count or 0) > ITEMS_MAX:
        raise TooManyItems(count)
    lines = await _apply_connectors(session, user_id, canvas, connectors)
    if created or changed or deleted or lines.changed:
        canvas.updated_at = func.now()
        await session.flush()
    shown = {item.id for item in (*found, *(item for item, _ in updated))}
    items = list(
        await session.scalars(
            select(CanvasItem)
            .where(CanvasItem.id.in_(shown))
            .order_by(CanvasItem.z, CanvasItem.id)
            .execution_options(populate_existing=True)
        )
    )
    saved = list(
        await session.scalars(
            select(CanvasConnector)
            .where(CanvasConnector.id.in_(lines.shown))
            .order_by(CanvasConnector.id)
            .execution_options(populate_existing=True)
        )
    )
    return ChangesResult(
        items=items,
        ids=ids,
        skipped=skipped,
        connectors=saved,
        connector_ids=lines.ids,
        skipped_connectors=lines.skipped,
        dropped_connectors=lines.dropped,
    )


@dataclass
class _ConnectorsDone:
    """What a batch did to the connectors: the ids to answer with, each
    created or repeated connector's id by client_id, the updates skipped,
    the creates dropped and whether anything changed."""

    shown: set[int] = field(default_factory=set)
    ids: dict[uuid.UUID, int] = field(default_factory=dict)
    skipped: list[int] = field(default_factory=list)
    dropped: list[uuid.UUID] = field(default_factory=list)
    changed: bool = False


async def _connector_ends(
    session: AsyncSession, user_id: int, canvas: Canvas, changes: ConnectorChanges
) -> tuple[set[int], dict[uuid.UUID, int]]:
    """The items the creates name as ends that are shown on this canvas, by
    id and by client_id; _lock_touched already holds the existing ones, and
    those made in this batch are its own. FOR KEY SHARE again, in id order,
    keeps the ends from going before the lines are written. An id or
    client_id of an item elsewhere, on another canvas or another user's, is
    simply not among them."""
    ids = {end for c in changes.create for end in (c.source_id, c.target_id) if end is not None}
    client_ids = {
        end
        for c in changes.create
        for end in (c.source_client_id, c.target_client_id)
        if end is not None
    }
    if not ids and not client_ids:
        return set(), {}
    rows = (
        await session.execute(
            select(CanvasItem.id, CanvasItem.client_id)
            .outerjoin(Task, Task.id == CanvasItem.task_id)
            .where(
                CanvasItem.canvas_id == canvas.id,
                _shown_items(user_id),
                or_(CanvasItem.id.in_(ids), CanvasItem.client_id.in_(client_ids)),
            )
            .order_by(CanvasItem.id)
            .with_for_update(of=CanvasItem, read=True, key_share=True)
        )
    ).all()
    return {row.id for row in rows}, {row.client_id: row.id for row in rows}


async def _apply_connectors(
    session: AsyncSession, user_id: int, canvas: Canvas, changes: ConnectorChanges
) -> _ConnectorsDone:
    """The batch's connectors, after its items: deletes, creates, updates.

    A create whose client_id is a connector of this canvas is a repeat and
    gives that connector back (with other ends: ClientIdTaken). A create
    with an end that is not a shown item of this canvas (removed in another
    tab, or never here) is dropped, so a stale batch is saved without it,
    not refused forever. The same item at both ends is InvalidConnector. An
    update replaces the data; one of a connector not on the canvas is
    skipped, a delete of one does nothing."""
    done = _ConnectorsDone()
    if changes.delete:
        gone = await session.scalars(
            delete(CanvasConnector)
            .where(
                CanvasConnector.canvas_id == canvas.id,
                CanvasConnector.id.in_(changes.delete),
            )
            .returning(CanvasConnector.id)
        )
        done.changed = bool(list(gone))
    if changes.create:
        existing = {
            c.client_id: c
            for c in await session.scalars(
                select(CanvasConnector).where(
                    _shown_connectors(user_id, canvas.id),
                    CanvasConnector.client_id.in_([c.client_id for c in changes.create]),
                )
            )
        }
        item_ids, by_client_id = await _connector_ends(session, user_id, canvas, changes)

        def end(item_id: int | None, client_id: uuid.UUID | None) -> int | None:
            if client_id is not None:
                return by_client_id.get(client_id)
            return item_id if item_id in item_ids else None

        new: list[CanvasConnector] = []
        for c in changes.create:
            source = end(c.source_id, c.source_client_id)
            target = end(c.target_id, c.target_client_id)
            same = existing.get(c.client_id)
            if same is not None:
                if (same.source_id, same.target_id) != (source, target):
                    raise ClientIdTaken(c.client_id)
                done.shown.add(same.id)
                done.ids[c.client_id] = same.id
                continue
            if source is None or target is None:
                done.dropped.append(c.client_id)
                continue
            if source == target:
                raise InvalidConnector(f"A connector joins two items, not one (item {source})")
            new.append(
                CanvasConnector(
                    canvas_id=canvas.id,
                    client_id=c.client_id,
                    source_id=source,
                    target_id=target,
                    data=c.data.model_dump(),
                )
            )
        if new:
            session.add_all(new)
            await _flush(session)
            done.changed = True
            for connector in new:
                done.shown.add(connector.id)
                done.ids[connector.client_id] = connector.id
    if changes.update:
        found = {
            c.id: c
            for c in await session.scalars(
                select(CanvasConnector)
                .where(
                    _shown_connectors(user_id, canvas.id),
                    CanvasConnector.id.in_([u.id for u in changes.update]),
                )
                .order_by(CanvasConnector.id)
                .with_for_update(key_share=True)
                .execution_options(populate_existing=True)
            )
        }
        for change in changes.update:
            saved = found.get(change.id)
            if saved is None:
                done.skipped.append(change.id)
                continue
            data = change.data.model_dump()
            if saved.data != data:
                saved.data = data
                done.changed = True
            done.shown.add(saved.id)
        await _flush(session)
    if done.changed:
        count = await session.scalar(
            select(func.count())
            .select_from(CanvasConnector)
            .where(CanvasConnector.canvas_id == canvas.id)
        )
        if (count or 0) > CONNECTORS_MAX:
            raise TooManyConnectors(count)
    return done
