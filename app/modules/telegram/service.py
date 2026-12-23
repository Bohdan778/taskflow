"""Linking a Telegram account to a user (#30).

Settings issues a one-time token (create_link_token), shown as the link
t.me/<bot>?start=<token>; Telegram sends it back to the bot as
/start <token>, and link_account ties the Telegram user to the token's user.

- A token works once and only until expires_at: link_account consumes it
  with one DELETE ... RETURNING, so of two /start with the same token (a
  double tap, a resend) only one finds it.
- Issuing a token deletes the user's earlier ones: only the newest link works.
- Only the token's SHA-256 is stored.
- A Telegram account links to one user. Linking it to another moves it
  (the owner's decision, 2026-12-07): the token proves the web account, the
  /start the Telegram one.

Times come from the database clock (#65).

The bot commands (#31) read and write the linked user's data through the
task, schedule and user services; "today" is the local day in the timezone
from the user's settings. Open tasks are those in todo or in_progress."""

import enum
import hashlib
import secrets
from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta
from zoneinfo import ZoneInfo

from aiogram.utils.web_app import safe_parse_webapp_init_data
from pydantic import ValidationError
from sqlalchemy import case, delete, func, select, text
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncConnection, AsyncSession

from app.core.config import settings
from app.core.database import BIGINT_MAX
from app.core.security import verify_password
from app.modules.projects.models import Project
from app.modules.schedule import service as schedule_service
from app.modules.schedule.models import ScheduleEvent
from app.modules.tasks import service as task_service
from app.modules.tasks.models import OPEN_STATUSES, Task, TaskStatus
from app.modules.tasks.schemas import TaskListQuery
from app.modules.telegram.add_command import NewTask
from app.modules.telegram.models import TaskDraft, TelegramAccount, TelegramLinkToken
from app.modules.telegram.quick_add import QuickDraft
from app.modules.users import service as user_service
from app.modules.users.models import User

# Advisory lock class id of a Telegram account being linked:
# pg_advisory_xact_lock(TELEGRAM_LINK_LOCK, hashtext(<telegram user id>)).
TELEGRAM_LINK_LOCK = 30
# Advisory lock class id of the process polling a bot (#175), held for the
# process's life: pg_try_advisory_lock(BOT_POLLING_LOCK, hashtext(<bot id>)).
BOT_POLLING_LOCK = 175
# 32 random bytes: 43 characters of A-Z a-z 0-9 _ -, within the 64 that
# Telegram passes on as a /start parameter.
_TOKEN_BYTES = 32


class WrongPassword(ValueError):
    """The password given to link a Telegram is not the user's."""


class NoPassword(ValueError):
    """The user signs in with Google only: a password has to be set first."""


class LinkResult(enum.StrEnum):
    LINKED = "linked"
    MOVED = "moved"  # linked here, and unlinked from the user it had before
    INVALID = "invalid"  # no such token: wrong, used, replaced or expired


@dataclass(frozen=True)
class LinkOutcome:
    result: LinkResult
    # The email of the account linked to (None when INVALID): the bot names
    # it, so a link someone else sent cannot move a Telegram unnoticed.
    email: str | None = None


def _hash(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def link_lifetime() -> timedelta:
    """How long a link token works, from when it is made."""
    return timedelta(minutes=settings.TELEGRAM_LINK_TOKEN_TTL_MINUTES)


async def start_link(session: AsyncSession, user: User, password: str) -> tuple[str, datetime]:
    """create_link_token for a user who gave their password: the Telegram
    linked with it signs in without one, so a stolen session token alone
    must not get there (#401). Raises NoPassword, WrongPassword or
    SessionEnded; the user's earlier link then still works. Does not commit."""
    if user.password_hash is None:
        raise NoPassword
    if not await verify_password(user.password_hash, password):
        raise WrongPassword
    return await create_link_token(session, user.id, token_version=user.token_version)


async def create_link_token(
    session: AsyncSession, user_id: int, *, token_version: int
) -> tuple[str, datetime]:
    """A new one-time token for the user and when it expires; the user's
    earlier tokens stop working. Does not commit. token_version is the one
    the request authenticated with: if every session has ended since, this
    raises users.service.SessionEnded and makes no token (#313)."""
    await user_service.hold_session(session, user_id, token_version)
    await session.execute(delete(TelegramLinkToken).where(TelegramLinkToken.user_id == user_id))
    token = secrets.token_urlsafe(_TOKEN_BYTES)
    expires_at = await session.scalar(
        insert(TelegramLinkToken)
        .values(
            token_hash=_hash(token),
            user_id=user_id,
            expires_at=func.now() + link_lifetime(),
        )
        .returning(TelegramLinkToken.expires_at)
    )
    assert expires_at is not None
    return token, expires_at


async def link_account(
    session: AsyncSession,
    token: str,
    *,
    telegram_user_id: int,
    chat_id: int,
    username: str | None,
) -> LinkOutcome:
    """Link the Telegram user to the token's user, using the token up. The
    owner gets an email about it (#401), if their address is confirmed.
    Does not commit."""
    # Here, not at the top: mail.service imports notifications, which import
    # the bot, which imports this module.
    from app.modules.mail import service as mail_service
    from app.modules.mail.messages import MailKind

    user_id = await session.scalar(
        delete(TelegramLinkToken)
        .where(
            TelegramLinkToken.token_hash == _hash(token), TelegramLinkToken.expires_at > func.now()
        )
        .returning(TelegramLinkToken.user_id)
    )
    if user_id is None:
        return LinkOutcome(LinkResult.INVALID)

    # Two users linking the same Telegram account at once: one after the
    # other, or both would pass the check below and one insert would fail on
    # the unique telegram_user_id.
    await session.execute(
        select(func.pg_advisory_xact_lock(TELEGRAM_LINK_LOCK, func.hashtext(str(telegram_user_id))))
    )
    moved_from = await session.scalar(
        delete(TelegramAccount)
        .where(
            TelegramAccount.telegram_user_id == telegram_user_id,
            TelegramAccount.user_id != user_id,
        )
        .returning(TelegramAccount.user_id)
    )
    values = {
        "telegram_user_id": telegram_user_id,
        "chat_id": chat_id,
        "username": username,
        "linked_at": func.now(),
    }
    await session.execute(
        insert(TelegramAccount)
        .values(user_id=user_id, **values)
        .on_conflict_do_update(index_elements=[TelegramAccount.user_id], set_=values)
    )
    owner = (
        await session.execute(select(User.email, User.email_verified_at).where(User.id == user_id))
    ).one()
    if owner.email_verified_at is not None:  # an unconfirmed one may be a stranger's
        await mail_service.queue(session, user_id, MailKind.TELEGRAM_LINKED)
    return LinkOutcome(
        LinkResult.MOVED if moved_from is not None else LinkResult.LINKED, owner.email
    )


async def try_lock_polling(connection: AsyncConnection, bot_id: int) -> bool:
    """Take the lock of polling bot `bot_id` for as long as `connection` is
    open; False if another process holds it. Only processes on this
    database see the lock: a bot of another environment needs its own token.
    Commits, so the connection does not sit in an open transaction. The lock
    belongs to the database session, so a running bot checks that it still
    holds it (holds_polling_lock), and it needs a session of its own: not
    through PgBouncer in transaction mode (#40)."""
    locked = await connection.scalar(
        select(func.pg_try_advisory_lock(BOT_POLLING_LOCK, func.hashtext(str(bot_id))))
    )
    await connection.commit()
    return bool(locked)


async def holds_polling_lock(connection: AsyncConnection) -> bool:
    """Whether `connection` still holds a polling lock. Raises if the
    connection is gone (a Postgres restart): its lock went with it."""
    held = await connection.scalar(
        text(
            "SELECT count(*) FROM pg_locks WHERE locktype = 'advisory' "
            "AND classid = :lock AND pid = pg_backend_pid()"
        ),
        {"lock": BOT_POLLING_LOCK},
    )
    await connection.commit()
    return bool(held)


async def get_account(session: AsyncSession, user_id: int) -> TelegramAccount | None:
    return await session.get(TelegramAccount, user_id, populate_existing=True)


async def unlink(session: AsyncSession, user_id: int) -> None:
    """Forget the user's Telegram account, if any, and void the links they
    started and have not finished (#313), so none of them links afterwards.
    Does not commit.

    Tokens go first, so a link_account at the same moment cannot survive:
    if it deletes its token after this, it waits for this transaction and
    then finds the token gone; if it deleted it before, the token DELETE
    here waits for it to commit, and the account DELETE after it (a new
    snapshot under read committed) sees and removes the new link."""
    await session.execute(delete(TelegramLinkToken).where(TelegramLinkToken.user_id == user_id))
    await session.execute(delete(TelegramAccount).where(TelegramAccount.user_id == user_id))


# How far ahead of this server's clock initData's auth_date may be.
INIT_DATA_CLOCK_SKEW = timedelta(seconds=60)


class InvalidInitData(ValueError):
    """initData that is not Telegram's, not whole, or too old."""


def checked_telegram_user_id(
    init_data: str, *, bot_token: str, now: datetime, max_age: timedelta
) -> int:
    """The Telegram user who opened the Mini App (#204), from its initData:
    signed by Telegram for this bot (the hash of every other field, keyed by
    the bot token) and made at most max_age ago.
    Raises InvalidInitData otherwise, with no word on which check failed."""
    try:
        data = safe_parse_webapp_init_data(bot_token, init_data)
    except (ValueError, ValidationError, RecursionError) as e:
        # RecursionError: JSON nested too deep to read (#384).
        raise InvalidInitData from e
    if data.user is None:
        raise InvalidInitData
    if not 0 < data.user.id <= BIGINT_MAX:  # past BIGINT the lookup would be a 500 (#392)
        raise InvalidInitData
    if data.auth_date.tzinfo is None:  # an ISO date, not Telegram's Unix time (#384)
        raise InvalidInitData
    age = now - data.auth_date
    if age > max_age:
        raise InvalidInitData
    if age < -INIT_DATA_CLOCK_SKEW:
        raise InvalidInitData
    return data.user.id


async def linked_user_id(session: AsyncSession, telegram_user_id: int) -> int | None:
    """The user this Telegram account is linked to, or None."""
    return await session.scalar(
        select(TelegramAccount.user_id).where(TelegramAccount.telegram_user_id == telegram_user_id)
    )


async def _zone(session: AsyncSession, user_id: int) -> ZoneInfo:
    # get_settings creates a missing row: the caller commits (or not, for a read).
    return ZoneInfo((await user_service.get_settings(session, user_id)).timezone)


async def user_now(session: AsyncSession, user_id: int) -> datetime:
    """The current time in the user's timezone (aware)."""
    return datetime.now(await _zone(session, user_id))


@dataclass(frozen=True)
class Today:
    """`tasks` is the page to show (at most the `limit` asked for); `total_tasks`
    counts every open task due today or overdue, shown or not."""

    day: date
    tasks: list[Task]
    total_tasks: int
    events: list[ScheduleEvent]


async def today(
    session: AsyncSession, user_id: int, now: datetime, limit: int = 20, day: date | None = None
) -> Today:
    """The user's local day (`day`, or that of `now`): the first `limit` open
    tasks due that day (local day [start, end)) by due time, then, in the room
    left, the overdue ones (due before the start of the day), oldest first;
    tasks without a due date are not included. The events that intersect the
    day. `now` is aware, in the user's zone (user_now).

    Two queries, each loading at most `limit` tasks, so a long backlog of
    overdue tasks neither hides today's tasks nor is loaded whole."""
    zone = now.tzinfo
    assert isinstance(zone, ZoneInfo)
    day = day or now.date()
    start = user_service.midnight(day, zone)
    end = user_service.midnight(day + timedelta(days=1), zone)
    due, due_total = await task_service.list_user_tasks(
        session,
        user_id,
        TaskListQuery(
            status=list(OPEN_STATUSES), due_from=start, due_to=end, sort="due_at", limit=limit
        ),
    )
    room = limit - len(due)
    # Without room only the count is needed: one row is the least a page holds.
    overdue, overdue_total = await task_service.list_user_tasks(
        session,
        user_id,
        TaskListQuery(status=list(OPEN_STATUSES), due_to=start, sort="due_at", limit=max(room, 1)),
    )
    # due_at < end never matches a NULL due_at, so tasks without one are out.
    events = await schedule_service.list_user_events(session, user_id, start, end)
    return Today(day, [*due, *overdue[: max(room, 0)]], due_total + overdue_total, events)


@dataclass(frozen=True)
class DaySummary:
    """The evening summary of a local day (#32): the first `limit` tasks done
    that day and of the open ones due by its end (overdue included), with
    the totals of each, and how many events the next day has."""

    day: date
    done: list[Task]
    done_total: int
    open: list[Task]
    open_total: int
    tomorrow_events: int


async def day_summary(
    session: AsyncSession, user_id: int, day: date, limit: int = 20
) -> DaySummary:
    zone = await _zone(session, user_id)
    start = user_service.midnight(day, zone)
    end = user_service.midnight(day + timedelta(days=1), zone)
    done_in_day = (
        Task.user_id == user_id,
        Task.status == TaskStatus.DONE,
        Task.completed_at >= start,
        Task.completed_at < end,
        task_service.visible_tasks(),
    )
    done = await session.scalars(
        select(Task).where(*done_in_day).order_by(Task.completed_at, Task.id).limit(limit)
    )
    done_total = await session.scalar(select(func.count()).select_from(Task).where(*done_in_day))
    open_, open_total = await task_service.list_user_tasks(
        session,
        user_id,
        TaskListQuery(status=list(OPEN_STATUSES), due_to=end, sort="due_at", limit=limit),
    )
    tomorrow = await schedule_service.list_user_events(
        session, user_id, end, user_service.midnight(day + timedelta(days=2), zone)
    )
    return DaySummary(day, list(done), done_total or 0, open_, open_total, len(tomorrow))


async def open_tasks(
    session: AsyncSession, user_id: int, now: datetime, limit: int = 20, offset: int = 0
) -> tuple[list[Task], int]:
    """`limit` open tasks from `offset` and how many open tasks there are in all.

    Ordered by the bot's groups, Overdue → Today → Later → No date, so each
    group is contiguous across pages (#271); within a group the most important
    (priority 1) first, ties by id. Filters, page and total come from
    task_service.list_user_tasks, like the task list (#295). `now` is aware,
    in the user's zone: its date is the local today, the same one the caller
    draws the headers with."""
    zone = now.tzinfo
    assert isinstance(zone, ZoneInfo)
    start = user_service.midnight(now.date(), zone)
    end = user_service.midnight(now.date() + timedelta(days=1), zone)
    group = case(
        (Task.due_at.is_(None), 3),
        (Task.due_at < start, 0),
        (Task.due_at < end, 1),
        else_=2,
    )
    return await task_service.list_user_tasks(
        session,
        user_id,
        TaskListQuery(status=list(OPEN_STATUSES), limit=limit, offset=offset),
        order_by=(group, Task.priority),
    )


async def project_names(session: AsyncSession, user_id: int, ids: set[int]) -> dict[int, str]:
    """The names of the user's projects among `ids`, by id."""
    if not ids:
        return {}
    rows = await session.execute(
        select(Project.id, Project.name).where(Project.user_id == user_id, Project.id.in_(ids))
    )
    return {project_id: name for project_id, name in rows}


async def upcoming_events(
    session: AsyncSession, user_id: int, days: int = 7
) -> list[ScheduleEvent]:
    """Events from now (one already in progress is included) to the end of the
    local day `days - 1` days ahead; today is the first day."""
    zone = await _zone(session, user_id)
    now = datetime.now(zone)
    end = user_service.midnight(now.date() + timedelta(days=days), zone)
    return await schedule_service.list_user_events(session, user_id, now.astimezone(UTC), end)


async def add_task(session: AsyncSession, user_id: int, new: NewTask) -> Task:
    """Create the task from /add, its due date stored in UTC. Does not commit."""
    due_at = new.due_at.astimezone(UTC) if new.due_at is not None else None
    return await task_service.create_task(
        session, user_id, title=new.title, priority=new.priority, due_at=due_at
    )


async def complete_task(session: AsyncSession, user_id: int, task_id: int) -> tuple[Task, bool]:
    """Mark the task done, like PATCH /tasks/{id}/status. The flag is False if
    it already was done. Raises task_service.TaskNotFound. Does not commit.

    The board lock is taken before the status is read, like every writer of a
    status does (see task_service.lock_board): a /done sent twice, or a change
    on the web, then cannot leave this one working with a stale status."""
    await task_service.lock_board(session, user_id)
    status = (await task_service.get_task(session, user_id, task_id)).status
    task = await task_service.set_status(session, user_id, task_id, TaskStatus.DONE)
    return task, status != TaskStatus.DONE


# --- quick add (#203) ------------------------------------------------------------

DRAFT_TTL = timedelta(days=7)


async def save_draft(
    session: AsyncSession, user_id: int, chat_id: int, source_message_id: int, draft: QuickDraft
) -> TaskDraft:
    """Store the draft (its deadline in UTC), and delete this user's drafts
    older than DRAFT_TTL, left without an answer. Does not commit."""
    await session.execute(
        delete(TaskDraft).where(
            TaskDraft.user_id == user_id, TaskDraft.created_at < func.now() - DRAFT_TTL
        )
    )
    row = TaskDraft(
        user_id=user_id,
        chat_id=chat_id,
        source_message_id=source_message_id,
        title=draft.title,
        description=draft.description,
        priority=draft.priority,
        due_at=draft.due_at.astimezone(UTC) if draft.due_at is not None else None,
    )
    session.add(row)
    await session.flush()
    return row


async def _locked_draft(session: AsyncSession, user_id: int, draft_id: int) -> TaskDraft | None:
    return await session.scalar(
        select(TaskDraft)
        .where(
            TaskDraft.id == draft_id,
            TaskDraft.user_id == user_id,
            # Older ones are expired, whether or not pruned yet.
            TaskDraft.created_at >= func.now() - DRAFT_TTL,
        )
        .with_for_update()
    )


async def create_from_draft(
    session: AsyncSession, user_id: int, draft_id: int
) -> tuple[Task, TaskDraft] | None:
    """Create the task of the user's draft and delete the draft; None if
    there is no such draft (created, cancelled, expired, or not theirs).

    The draft is locked first: a second press waits for the first, then
    finds it deleted, so one draft makes one task. Raises
    task_service.NoRoomAtEnd as add_task does; the draft then stays. Does
    not commit."""
    draft = await _locked_draft(session, user_id, draft_id)
    if draft is None:
        return None
    task = await task_service.create_task(
        session,
        user_id,
        title=draft.title,
        description=draft.description,
        priority=draft.priority,
        due_at=draft.due_at,
    )
    await session.delete(draft)
    await session.flush()
    return task, draft


async def drop_draft(session: AsyncSession, user_id: int, draft_id: int) -> bool:
    """Delete the user's draft; False if there was none. Does not commit."""
    draft = await _locked_draft(session, user_id, draft_id)
    if draft is None:
        return False
    await session.delete(draft)
    await session.flush()
    return True
