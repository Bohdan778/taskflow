"""Task business logic. All status changes go through here so that every
change is recorded in task_status_history within the caller's transaction.

Kanban order (move_task): a column is the user's tasks with one status,
ordered by (position, id). Positions are fractional (tasks.position is
Numeric(20, 10)): a card dropped between two others gets the midpoint of
their positions, at the top of a column one step below the first card, at
the bottom one step above the last. Clients never send positions for a move,
only the card it goes under, so a stale client view cannot produce a
collision."""

import asyncio
from collections.abc import AsyncIterator, Collection, Sequence
from decimal import Decimal
from typing import Any, Literal

from sqlalchemy import ColumnElement, Select, and_, func, or_, select, true, tuple_
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import QueryableAttribute

from app.core.config import settings
from app.modules.projects import service as project_service
from app.modules.tasks import files
from app.modules.tasks.models import (
    OPEN_STATUSES,
    Task,
    TaskAttachment,
    TaskStatus,
    TaskStatusHistory,
)
from app.modules.tasks.schemas import TaskListQuery
from app.modules.users.models import DEFAULT_TIMEZONE, User, UserSettings

POSITION_STEP = Decimal(1)
# tasks.position is Numeric(20, 10): at most 10 digits before the point.
POSITION_LIMIT = Decimal(10) ** 10


class NoRoomAtEnd(ValueError):
    """The last task's position is too close to the column limit to append."""


class TooManyTasks(NoRoomAtEnd):
    """The user already has settings.TASKS_MAX_PER_USER tasks, archived ones
    included (#329). A kind of NoRoomAtEnd, so every caller that answers
    that one (the API's 409, the bot's "no room" reply) answers this one too,
    with this message where it shows the error's own text."""


async def next_position(session: AsyncSession, user_id: int) -> Decimal:
    """Position that puts a new task at the end of the user's list.

    Raises NoRoomAtEnd if that position would not fit in the column (only
    possible after a client set a position near the limit)."""
    last = await session.scalar(select(func.max(Task.position)).where(Task.user_id == user_id))
    position = POSITION_STEP if last is None else last + POSITION_STEP
    if position >= POSITION_LIMIT:
        raise NoRoomAtEnd("no room at the end of the list; pass position explicitly")
    return position


_SORT_COLUMNS = {
    "position": Task.position,
    "due_at": Task.due_at,
    "priority": Task.priority,
    "created_at": Task.created_at,
    "updated_at": Task.updated_at,
    "title": Task.title,
}


def visible_tasks() -> ColumnElement[bool]:
    """The condition for a task that reads show: the task list, the bot and
    the deadline reminders (#300). Ownership is not part of it, as reminders
    read every user's tasks. No task is hidden yet, so it is always true (and
    drops out of the SQL); a hidden state such as a soft delete goes here.
    Not every read applies it: lookups by id (get_task, _user_task and so
    every edit, the move_task anchor, ensure_linkable), the archive job
    (users_to_archive, archive_user_tasks), _rest_of_column and analytics
    read tasks without it; a soft delete decides what each of them does.
    Callers in other modules use it through the module,
    `task_service.visible_tasks()`, so that a test can replace it."""
    return true()


def _filtered(user_id: int, params: TaskListQuery) -> Select:
    query = select(Task).where(Task.user_id == user_id, visible_tasks())
    if params.status:
        query = query.where(Task.status.in_(params.status))
    if params.priority:
        query = query.where(Task.priority.in_(params.priority))
    if params.project_id is not None:
        query = query.where(Task.project_id == params.project_id)
    if params.category is not None:
        query = query.where(Task.category == params.category)
    if params.due_from is not None:
        query = query.where(Task.due_at >= params.due_from)
    if params.due_to is not None:
        query = query.where(Task.due_at < params.due_to)
    return query


async def list_user_tasks(
    session: AsyncSession,
    user_id: int,
    params: TaskListQuery,
    *,
    order_by: Sequence[ColumnElement[Any] | QueryableAttribute[Any]] | None = None,
) -> tuple[list[Task], int]:
    """One page of the user's tasks matching the filters (at most
    params.limit), plus the total number of matching tasks. Ties in the sort column
    are broken by id; with `sort`, tasks without the sort value (only due_at
    can be NULL) go last in both directions. `order_by`, for a caller that
    needs an order `sort` cannot express (the bot's /tasks groups), replaces
    `sort`; ties are still broken by id, but NULL placement is the caller's
    (PostgreSQL puts NULLs first in a descending order).

    The total is counted by a window function in the same query as the page,
    so both come from one snapshot. Only a page past the end has no row to
    carry it; then a separate COUNT is run."""
    query = _filtered(user_id, params)

    if order_by is None:
        descending = params.sort.startswith("-")
        column = _SORT_COLUMNS[params.sort.lstrip("-")]
        order_by = ((column.desc() if descending else column.asc()).nulls_last(),)
    rows = (
        await session.execute(
            query.add_columns(func.count().over())
            .order_by(*order_by, Task.id)
            .limit(params.limit)
            .offset(params.offset)
        )
    ).all()
    if rows:
        return [task for task, _ in rows], rows[0][1]
    if params.offset == 0:
        return [], 0
    total = await session.scalar(select(func.count()).select_from(query.subquery()))
    return [], total or 0


async def _check_room_for_task(session: AsyncSession, user_id: int) -> None:
    """Raises TooManyTasks if the user has TASKS_MAX_PER_USER tasks (archived
    ones count: they stay in the database and in the archive's list). Under
    lock_board, which every create takes."""
    cap = settings.TASKS_MAX_PER_USER
    count = await session.scalar(
        select(func.count()).select_from(Task).where(Task.user_id == user_id)
    )
    if (count or 0) >= cap:
        raise TooManyTasks(
            f"You can have at most {cap} tasks, archived ones included: delete some to add more"
        )


async def create_task(session: AsyncSession, user_id: int, **fields) -> Task:
    """Add a task (status todo) plus its initial history record. Does not commit.

    Raises ProjectNotFound / ProjectArchived if project_id is not an active
    project of this user, TooManyTasks if the user has TASKS_MAX_PER_USER
    tasks, NoRoomAtEnd if the list has no room at its end."""
    if fields.get("project_id") is not None:
        await project_service.ensure_assignable(session, user_id, fields["project_id"])
    # Under the board lock, so two creates at once cannot both pass the count
    # check, and concurrent appends (other creates, or a move_task below the
    # last card) cannot pick the same max + step.
    await lock_board(session, user_id)
    await _check_room_for_task(session, user_id)
    if fields.get("position") is None:
        fields["position"] = await next_position(session, user_id)
    task = Task(user_id=user_id, status=TaskStatus.TODO, **fields)
    session.add(task)
    await session.flush()
    session.add(TaskStatusHistory(task_id=task.id, old_status=None, new_status=task.status))
    await session.refresh(task)  # load server-generated created_at / updated_at
    return task


class InvalidTaskRange(ValueError):
    """start_at is after due_at."""


async def update_fields(session: AsyncSession, task: Task, fields: dict) -> None:
    """Apply plain field updates (everything except status) and validate the
    merged start_at/due_at range, which the schema cannot see on a partial update.

    Moving the task to another project requires an active project of the same
    user (ProjectNotFound / ProjectArchived). Re-sending the task's current
    project is not a move, so it is allowed even if that project is archived.
    Tasks already inside a project are not touched when it is archived."""
    new_project = fields.get("project_id")
    if new_project is not None and new_project != task.project_id:
        await project_service.ensure_assignable(session, task.user_id, new_project)
    for name, value in fields.items():
        setattr(task, name, value)
    if task.start_at is not None and task.due_at is not None and task.start_at > task.due_at:
        raise InvalidTaskRange("start_at must not be after due_at")


def change_status(session: AsyncSession, task: Task, new_status: TaskStatus) -> bool:
    """Set the status and record history. Returns False if nothing changed.
    Also maintains completed_at: set when entering done, cleared when returning
    to todo / in_progress (archiving a finished task keeps it). It is set to
    now() of the database, like created_at and the history row's changed_at:
    the transaction start time, so it equals that row's changed_at. Until the
    flush the attribute holds that SQL expression, and the flush expires it:
    refresh the task before reading it again.
    Does not commit: the caller commits task and history together."""
    if task.status == new_status:
        return False
    session.add(TaskStatusHistory(task_id=task.id, old_status=task.status, new_status=new_status))
    task.status = new_status
    if new_status == TaskStatus.DONE:
        if task.completed_at is None:
            task.completed_at = func.now()
    elif new_status != TaskStatus.ARCHIVED:
        task.completed_at = None
    return True


class TaskNotFound(LookupError):
    """The task being changed (which="task") or the after_id task
    (which="after_id") does not exist or belongs to another user."""

    def __init__(self, which: Literal["task", "after_id"]):
        super().__init__(which)
        self.which = which


class AnchorNotInColumn(ValueError):
    """The after_id task is not in the target column (the client's view is stale)."""


async def lock_board(session: AsyncSession, user_id: int) -> None:
    """Serialize changes of status or position for one user until the
    transaction ends: every such writer takes this lock before reading the
    tasks it changes, so it never builds on a status or position another
    request is about to change (history chains and positions stay consistent).
    Appending a task (create_task computing next_position) takes it too,
    since max(position) is what a drop below the last card builds on, and so
    does deleting a task, since a move may build on it as its after_id.

    Every way of deleting a task must take this lock: set_status and
    move_task read their task without a row lock and rely on it not being
    deleted until they have written and reloaded it (#78).

    FOR NO KEY UPDATE on the users row: it conflicts with itself but not with
    the FOR KEY SHARE that inserts of the user's tasks, projects and other
    child rows take, so those are not held up."""
    await session.execute(select(User.id).where(User.id == user_id).with_for_update(key_share=True))


async def _user_task(
    session: AsyncSession, user_id: int, task_id: int, *, lock: bool = False
) -> Task:
    """The user's task. With lock, its row is locked FOR NO KEY UPDATE until
    the transaction ends (the lock its UPDATE takes anyway, taken before
    reading): a DELETE in progress finishes first and the task is not found,
    or waits until this change commits."""
    task = await session.get(Task, task_id, with_for_update={"key_share": True} if lock else None)
    if task is None or task.user_id != user_id:
        raise TaskNotFound("task")
    return task


async def _loaded(session: AsyncSession, task: Task) -> Task:
    """Flush the change and reload the values the database computes
    (updated_at, completed_at), still inside the transaction and under its
    locks: after the commit a concurrent DELETE may already have removed the
    row, and the reload would fail although the change is saved."""
    await session.flush()
    await session.refresh(task)
    return task


async def get_task(session: AsyncSession, user_id: int, task_id: int) -> Task:
    """GET /tasks/{id}. Raises TaskNotFound for a missing or foreign task."""
    return await _user_task(session, user_id, task_id)


async def ensure_linkable(session: AsyncSession, user_id: int, task_id: int) -> None:
    """Check that another row (a schedule event) may reference this task:
    it is the user's. Raises TaskNotFound.

    The task's row is locked FOR KEY SHARE until the transaction ends, so it
    still exists when the referencing row is written: a DELETE of the task in
    progress finishes first and the task is not found here, or waits for the
    referencing row (#81). It is the lock the foreign key check takes anyway,
    taken before the check instead of at the write; it blocks only a DELETE
    (or a change of the id), not edits of the task or the board lock.

    A caller that already holds a row deleting this task would update (an
    event linking to it, SET NULL) must not call this for the same task, or
    the two can deadlock."""
    found = await session.scalar(
        select(Task.id)
        .where(Task.id == task_id, Task.user_id == user_id)
        .with_for_update(read=True, key_share=True)
    )
    if found is None:
        raise TaskNotFound("task")


async def ensure_all_linkable(
    session: AsyncSession, user_id: int, task_ids: Collection[int]
) -> None:
    """ensure_linkable for many tasks in one query (a canvas batch of up to
    2000 cards): every task is the user's, each row locked FOR KEY SHARE,
    in id order. Raises TaskNotFound if any is missing or foreign."""
    wanted = set(task_ids)
    if not wanted:
        return
    found = await session.scalars(
        select(Task.id)
        .where(Task.id.in_(wanted), Task.user_id == user_id)
        .order_by(Task.id)
        .with_for_update(read=True, key_share=True)
    )
    if len(set(found)) != len(wanted):
        raise TaskNotFound("task")


async def set_status(session: AsyncSession, user_id: int, task_id: int, status: TaskStatus) -> Task:
    """PATCH /tasks/{id}/status: change_status under the board lock.
    Raises TaskNotFound. Does not commit; returns the task as it will be saved."""
    await lock_board(session, user_id)
    task = await _user_task(session, user_id, task_id)
    change_status(session, task, status)
    return await _loaded(session, task)


async def delete_task(session: AsyncSession, user_id: int, task_id: int) -> None:
    """DELETE /tasks/{id} under the board lock: a move that builds on this
    task (as the card it goes under) finishes first, or runs after the delete
    and finds it gone. The lock also keeps the task in place for set_status
    and move_task, which do not lock its row (see lock_board). Raises
    TaskNotFound. Does not commit."""
    await lock_board(session, user_id)
    task = await _user_task(session, user_id, task_id)
    await session.delete(task)


async def update_task(session: AsyncSession, user_id: int, task_id: int, fields: dict) -> Task:
    """PATCH /tasks/{id}: update_fields plus change_status for "status". A
    change of status or position takes the board lock first, like move_task;
    every change locks the task's row, so a concurrent DELETE cannot remove
    it between reading and writing. Raises TaskNotFound, InvalidTaskRange,
    ProjectNotFound / ProjectArchived. Does not commit; returns the task as
    it will be saved."""
    fields = dict(fields)
    if "status" in fields or "position" in fields:
        await lock_board(session, user_id)
    task = await _user_task(session, user_id, task_id, lock=True)
    new_status = fields.pop("status", None)
    await update_fields(session, task, fields)
    if new_status is not None:
        change_status(session, task, new_status)
    return await _loaded(session, task)


# The smallest step tasks.position can store.
_POSITION_QUANTUM = Decimal("1E-10")


def _between(prev: Decimal | None, next_: Decimal | None) -> Decimal | None:
    """A position strictly between the neighbours (None means no neighbour on
    that side; at least one must be given), or None if the column has no room
    there: equal neighbours, a gap below 1e-10, or the column's limit."""
    if next_ is None:
        assert prev is not None
        position = prev + POSITION_STEP
        return position if position < POSITION_LIMIT else None
    if prev is None:
        position = next_ - POSITION_STEP
        return position if position > -POSITION_LIMIT else None
    position = ((prev + next_) / 2).quantize(_POSITION_QUANTUM)
    return position if prev < position < next_ else None


async def move_task(
    session: AsyncSession,
    user_id: int,
    task_id: int,
    status: TaskStatus,
    after_id: int | None,
) -> Task:
    """Put the task into the status column right below after_id, or at the top
    of the column when after_id is None. A column change goes through
    change_status (history, completed_at). Does not commit; returns the task
    as it will be saved.

    Holds the user's board lock (lock_board), so two concurrent drops onto
    the same spot cannot get the same position.

    Raises TaskNotFound if either task is missing or not the user's, and
    AnchorNotInColumn if after_id is in another column."""
    await lock_board(session, user_id)

    task = await _user_task(session, user_id, task_id)
    anchor = None
    if after_id is not None:
        anchor = await session.get(Task, after_id)
        if anchor is None or anchor.user_id != user_id:
            raise TaskNotFound("after_id")
        if anchor.status != status:
            raise AnchorNotInColumn("after_id task is not in the target column")

    rest = _rest_of_column(user_id, status, task.id)
    if anchor is not None:
        rest = rest.where(tuple_(Task.position, Task.id) > tuple_(anchor.position, anchor.id))
    below = await session.scalar(rest.limit(1))

    prev = anchor.position if anchor is not None else None
    next_ = below.position if below is not None else None
    change_status(session, task, status)
    if prev is None and next_ is None:
        return await _loaded(session, task)  # the column is empty: any position will do
    position = _between(prev, next_)
    if position is not None:
        task.position = position
        return await _loaded(session, task)

    # No room: renumber the whole column with the task in its new place.
    column = list(await session.scalars(_rest_of_column(user_id, status, task.id)))
    index = 0 if anchor is None else column.index(anchor) + 1
    column.insert(index, task)
    _renumber(column)
    return await _loaded(session, task)


def _rest_of_column(user_id: int, status: TaskStatus, excluded_id: int) -> Select:
    """The user's tasks in the status column except excluded_id, in board order."""
    return (
        select(Task)
        .where(Task.user_id == user_id, Task.status == status, Task.id != excluded_id)
        .order_by(Task.position, Task.id)
    )


def _renumber(ordered: list[Task]) -> None:
    """Give the tasks positions POSITION_STEP, 2 * POSITION_STEP, ... in the
    given order. A column has far fewer than 10**10 tasks, so this always fits."""
    for i, task in enumerate(ordered, start=1):
        task.position = POSITION_STEP * i


# Owners the archive job handles in one run, at most; the rest wait for the next.
ARCHIVE_USERS_BATCH = 100


def _local_day_start() -> ColumnElement:
    """The start of the task owner's current day (user_settings.timezone) as
    a UTC instant, from the database clock: the local date of now(), at 00:00
    there, so a day with a change to or from summer time is right too.
    Needs user_settings in the query (_with_zone); without a row, the default
    timezone, as users.service.get_settings would create it."""
    zone = func.coalesce(UserSettings.timezone, DEFAULT_TIMEZONE)
    return func.timezone(zone, func.date_trunc("day", func.timezone(zone, func.now())))


def _with_zone(query: Select) -> Select:
    # Outer: a user without a settings row is still archived (default zone).
    return query.outerjoin(UserSettings, UserSettings.user_id == Task.user_id)


def _archivable() -> ColumnElement[bool]:
    """Tasks the archive job puts away, in the owner's day: finished (done)
    before today, and open ones whose deadline was before today. Only tasks
    nobody changed today: a task taken out of the archive today (its
    updated_at moves) stays out until the next day ends, even with its
    deadline still in the past."""
    day_start = _local_day_start()
    return and_(
        Task.updated_at < day_start,
        or_(
            Task.status == TaskStatus.DONE,
            and_(Task.status.in_(OPEN_STATUSES), Task.due_at < day_start),
        ),
    )


async def users_to_archive(session: AsyncSession, limit: int = ARCHIVE_USERS_BATCH) -> list[int]:
    """Owners with tasks the archive job would put away, lowest id first."""
    return list(
        await session.scalars(
            _with_zone(select(Task.user_id))
            .where(_archivable())
            .group_by(Task.user_id)
            .order_by(Task.user_id)
            .limit(limit)
        )
    )


async def archive_user_tasks(session: AsyncSession, user_id: int) -> int:
    """Archive the user's tasks finished before today, and the open ones whose
    deadline day has ended, under the board lock like any status change
    (history rows, completed_at kept). Returns how many. Does not commit."""
    await lock_board(session, user_id)
    tasks = await session.scalars(
        _with_zone(select(Task)).where(Task.user_id == user_id, _archivable()).order_by(Task.id)
    )
    count = 0
    for task in tasks:
        change_status(session, task, TaskStatus.ARCHIVED)
        count += 1
    await session.flush()
    return count


class AttachmentNotFound(LookupError):
    """The attachment does not exist or is not on this task."""


class TooManyAttachments(ValueError):
    """The task already has files.MAX_PER_TASK attachments."""


class AttachmentQuotaExceeded(ValueError):
    """The user's files together would go over
    settings.ATTACHMENTS_MAX_BYTES_PER_USER (#241)."""


# Advisory lock class id of a user's attachments (#241):
# pg_advisory_xact_lock(ATTACHMENTS_LOCK, user_id). Two uploads of one user to
# different tasks lock different task rows, so without it both could pass
# the quota check. Nothing else takes it, so it cannot deadlock.
ATTACHMENTS_LOCK = 241


async def list_attachments(
    session: AsyncSession, user_id: int, task_id: int
) -> list[TaskAttachment]:
    """The task's attachments, oldest first, without their bytes.
    Raises TaskNotFound."""
    await _user_task(session, user_id, task_id)
    return list(
        await session.scalars(
            select(TaskAttachment)
            .where(TaskAttachment.task_id == task_id)
            .order_by(TaskAttachment.id)
        )
    )


async def add_attachment(
    session: AsyncSession, user_id: int, task_id: int, filename: str, data: bytes
) -> TaskAttachment:
    """Attach a file to the user's task after files.check_file. The task's
    row is locked, so two uploads at once cannot both pass the count check.
    The user's attachments are locked too (ATTACHMENTS_LOCK), so two uploads
    to different tasks cannot both pass the quota check.
    Raises TaskNotFound, files.InvalidFile, TooManyAttachments,
    AttachmentQuotaExceeded. Does not commit; returns the attachment without
    its bytes loaded."""
    await session.execute(select(func.pg_advisory_xact_lock(ATTACHMENTS_LOCK, user_id)))
    # Ownership first: someone else's task is a 404 whatever the file is.
    await _user_task(session, user_id, task_id, lock=True)
    name = files.clean_filename(filename)
    # Reading an Office file's XML can take a second or two on a hostile
    # file: in a thread, so other requests are served meanwhile.
    content_type = await asyncio.to_thread(files.check_file, name, data)
    count = await session.scalar(
        select(func.count()).select_from(TaskAttachment).where(TaskAttachment.task_id == task_id)
    )
    if (count or 0) >= files.MAX_PER_TASK:
        raise TooManyAttachments(f"A task can have at most {files.MAX_PER_TASK} files")
    used = await session.scalar(
        select(func.coalesce(func.sum(TaskAttachment.size), 0))
        .join(Task, Task.id == TaskAttachment.task_id)
        .where(Task.user_id == user_id)
    )
    quota = settings.ATTACHMENTS_MAX_BYTES_PER_USER
    if int(used or 0) + len(data) > quota:
        raise AttachmentQuotaExceeded(
            f"All your files together can take at most {quota // (1024 * 1024)} MB: "
            "delete some to attach more"
        )
    attachment = TaskAttachment(
        task_id=task_id, filename=name, content_type=content_type, size=len(data), content=data
    )
    session.add(attachment)
    await session.flush()
    await session.refresh(attachment, ["created_at"])
    return attachment


async def get_attachment(
    session: AsyncSession, user_id: int, task_id: int, attachment_id: int
) -> TaskAttachment:
    """One attachment of the user's task, without its bytes (read them with
    attachment_chunks). Raises TaskNotFound, AttachmentNotFound."""
    await _user_task(session, user_id, task_id)
    attachment = await session.scalar(
        select(TaskAttachment).where(
            TaskAttachment.id == attachment_id, TaskAttachment.task_id == task_id
        )
    )
    if attachment is None:
        raise AttachmentNotFound(attachment_id)
    return attachment


# Bytes of a file read from the database at once by a download (#329).
DOWNLOAD_CHUNK = 1024 * 1024


async def attachment_chunks(
    session: AsyncSession, attachment_id: int, size: int
) -> AsyncIterator[bytes]:
    """The file's bytes, DOWNLOAD_CHUNK at a time (#329): a download holds one
    chunk in memory, not the whole file, and no database connection while
    the client reads a chunk: each read ends its transaction before the
    chunk is handed on. A file deleted meanwhile ends early (its download
    comes out shorter than its Content-Length, and the client sees it as
    broken); attachments never change, so the chunks always belong to one
    file. Every read rolls the session back, which expires the objects it
    holds: read what is needed of them first."""
    for offset in range(0, size, DOWNLOAD_CHUNK):
        chunk = await session.scalar(
            select(func.substring(TaskAttachment.content, offset + 1, DOWNLOAD_CHUNK)).where(
                TaskAttachment.id == attachment_id
            )
        )
        await session.rollback()  # nothing was written: give the connection back
        if not chunk:
            return
        yield bytes(chunk)


async def delete_attachment(
    session: AsyncSession, user_id: int, task_id: int, attachment_id: int
) -> None:
    """Raises TaskNotFound, AttachmentNotFound. Does not commit."""
    attachment = await get_attachment(session, user_id, task_id, attachment_id)
    await session.delete(attachment)
