"""The Telegram bot's handlers: /start <token> linking (#30), the task and
schedule commands (#31) and an answer instead of silence when a handler
fails (#159). Thin: the telegram service decides; the replies are here.

Only private chats: a link opened in a group would tie the group to nobody
in particular, so /start there is ignored and the token stays usable; the
other commands would show one person's tasks to the whole group.

Every command acts for the TaskFlow user linked to the sender's Telegram
id (an unlinked sender gets NOT_LINKED), and shows days and times in that
user's timezone. Replies are HTML (#200; user text escaped), within
Telegram's 4096 UTF-16 units of visible text: lists are capped or paged and
long titles shortened. A Done button under a list edits that list in place."""

import html
import logging
import re
from collections.abc import Awaitable, Callable, Sequence
from contextlib import suppress
from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta, tzinfo
from typing import TYPE_CHECKING, Any

from aiogram import Bot, Dispatcher, F, Router
from aiogram.enums import ChatType
from aiogram.exceptions import TelegramAPIError, TelegramBadRequest
from aiogram.filters import Command, CommandObject, CommandStart
from aiogram.types import (
    BotCommand,
    BotCommandScopeAllPrivateChats,
    CallbackQuery,
    ErrorEvent,
    InlineKeyboardButton,
    InlineKeyboardMarkup,
    MaybeInaccessibleMessageUnion,
    MenuButtonDefault,
    MenuButtonWebApp,
    Message,
    ReactionTypeEmoji,
    ReplyParameters,
    Update,
    WebAppInfo,
)
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.core.config import settings
from app.core.database import INT_MAX
from app.modules.schedule.models import ScheduleEvent
from app.modules.tasks import service as task_service
from app.modules.tasks.models import Task
from app.modules.tasks.service import TaskNotFound
from app.modules.telegram import service
from app.modules.telegram.add_command import AddCommandError, parse_add
from app.modules.telegram.quick_add import QuickDraft, draft_from_text
from app.modules.telegram.service import LinkResult

if TYPE_CHECKING:  # reminders.service imports this module
    from app.modules.habits.schedule import StreakUnit
    from app.modules.habits.schemas import HabitWithLogs
    from app.modules.habits.service import Tap
    from app.modules.reminders.service import Snooze

logger = logging.getLogger(__name__)

# The linked account is named (its email, masked): a link is a bearer token,
# and one someone else sent would otherwise move this Telegram to their
# account without a word.
LINKED = "Your Telegram is now connected to the TaskFlow account {account}."
MOVED = (
    "Your Telegram is now connected to the TaskFlow account {account}; "
    "it was disconnected from the account it had before."
)
INVALID = "This link has expired or was already used. Open Settings in TaskFlow and connect again."
NO_TOKEN = "To connect TaskFlow, open Settings in TaskFlow and press Connect Telegram."
NOT_LINKED = (
    "This Telegram is not connected to TaskFlow. "
    "Open Settings in TaskFlow and press Connect Telegram."
)
SOMETHING_WRONG = "Something went wrong. Try again in a minute."
# Retrying cannot help here: the user has to make room first.
LIST_FULL = (
    "Can't add the task: your task list has no room at the end. "
    "Move or delete some tasks in TaskFlow and try again."
)
UNKNOWN = "I don't know that command. Send /help to see what I can do."
# HTML, as every reply: < and > written as &lt; and &gt;.
DONE_USAGE = (
    "Usage: /done &lt;task id&gt;, e.g. <code>/done 42</code>. "
    "Task ids are shown in /today and /tasks."
)
HELP = "\n".join(
    [
        "<b>What I can do</b>",
        "/today - tasks due today or overdue, and today's events",
        "/tasks - your open tasks, the most important first",
        "/add &lt;title&gt; [!1-!5] [today|tomorrow|DD.MM|YYYY-MM-DD] [HH:MM] - add a task, "
        "e.g. <code>/add Write report !1 tomorrow 18:00</code>",
        "Send or forward any text - I'll offer it as a task, with Create and Cancel",
        "/done &lt;task id&gt; - mark a task done; or press ✓ under a list",
        "/schedule - your events in the next 7 days",
        "/habits - today's habits and streaks; tap one to mark it",
        "/help - this list",
    ]
)
COMMANDS = [
    BotCommand(command="today", description="Tasks due today and today's events"),
    BotCommand(command="tasks", description="Open tasks, the most important first"),
    BotCommand(command="add", description="Add a task: /add <title> [!1-!5] [date] [time]"),
    BotCommand(command="done", description="Mark a task done: /done <task id>"),
    BotCommand(command="schedule", description="Events in the next 7 days"),
    BotCommand(command="habits", description="Today's habits: mark them in one tap"),
    BotCommand(command="help", description="What the bot can do"),
]

# What Telegram shows in an empty chat with the bot (at most 512 characters)
# and in its profile (at most 120). Set from here at start, so the real bot
# and a test one say the same; BotFather keeps the name, username and photo.
DESCRIPTION = (
    "TaskFlow in Telegram: today's tasks and events at a glance. Send or "
    "forward any text message to make it a task, finish tasks and mark your habits "
    "in one tap.\n\n"
    "Reminders come before deadlines and events, with buttons to finish or snooze them, "
    "plus a morning plan, an evening summary and a nudge for habits not yet "
    "marked.\n\n"
    "To connect your account, open TaskFlow, go to Settings → Telegram and "
    "press Connect Telegram. The link brings you back here."
)
SHORT_DESCRIPTION = "Your TaskFlow tasks, habits, schedule and reminders, right in Telegram."

MAX_TASKS = 20  # at most this many tasks (and Done buttons) in /today
TASKS_PAGE = 8  # tasks on one page of /tasks
# Telegram refuses a message over 4096 UTF-16 code units of visible text (see
# _visible_len): lists stop short of this length, the rest counted in
# "…and N more in TaskFlow.".
MAX_REPLY = 4000
MAX_TITLE = 100  # characters of a title in a list
MAX_BUTTON_TITLE = 24  # characters of a title on a Done button
BUTTONS_PER_ROW = 2
# tasks.id is a 4-byte integer: a larger id is no task, and would fail in SQL.
_MAX_TASK_ID = 2**31 - 1
_DONE_ARG = re.compile(r"#?([0-9]+)")
# done:<id> under lists sent before #200: the result is a new message. Since
# #200 done:<id>:t:<page> (a /tasks page) and done:<id>:d (/today): the list
# is edited in place. A page beyond 6 digits is no page anyone was shown.
# done:<id>:r (#202) is under a reminder, which is edited to the result.
_DONE_DATA = re.compile(r"done:([1-9][0-9]*)(?::(?:t:([0-9]{1,6})|(d)|(r)))?")
_PAGE_DATA = re.compile(r"tasks:([0-9]{1,6})")
# snz:<t|e>:<task or event id>:<deadline or start, epoch seconds>:<minutes> (#202)
_SNOOZE_DATA = re.compile(r"snz:([te]):([1-9][0-9]{0,9}):([0-9]{1,11}):(5|15|60)")
# qd:<draft id>:<c|x> (#203): Create or Cancel under a task draft. The id is
# a 4-byte integer: a 10-digit one beyond _MAX_TASK_ID is a draft gone (#290).
_DRAFT_DATA = re.compile(r"qd:([1-9][0-9]{0,9}):([cx])")
DRAFT_GONE = "Draft not found. Send the text again."
# Under the question about a login (#391): one of its numbers, or No.
_LOGIN_DATA = re.compile(r"mfa:([1-9][0-9]{0,9}):([1-9][0-9]|x)")
LOGIN_REQUEST = (
    "<b>Is this you logging in to TaskFlow?</b>\n"
    "Tap the number shown on the login page. Never tap a number someone sends you."
)
LOGIN_CONFIRMED = "✅ Login confirmed. Go back to the login page."
LOGIN_DENIED = "🚫 Login cancelled. Whoever tried it knows your password. Change it now: {link}"
LOGIN_WRONG_NUMBER = (
    "🚫 That was not the number on the login page, so the login was cancelled. "
    "If you were not logging in, change your password: {link}"
)
LOGIN_GONE = "This login request is no longer active."
CANCELLED = "Cancelled."
# Not ✅ (#203 asks for it): a bot may react only with Telegram's standard
# reactions, and ✅ is not one of them.
CREATED_REACTION = "👍"
NOOP = "noop"  # the page counter between ‹ and ›
HTML = "HTML"  # every message the bot builds is HTML: user text is escaped


@dataclass(frozen=True)
class Reply:
    text: str
    markup: InlineKeyboardMarkup | None = None


def mask_email(email: str) -> str:
    """ann@example.com -> a***@example.com: enough to recognise one's own."""
    local, _, domain = email.partition("@")
    return f"{local[:1]}***@{domain}"


# --- formatting --------------------------------------------------------------
# Day and month names are built from %a and %b (English in the C locale the
# bot runs with); the day number from .day, as %-d does not work on Windows.


def _day_month(day: date) -> str:
    return f"{day.day} {day:%b}"


def _weekday(day: date) -> str:
    return f"{day:%a} {day.day} {day:%b}"


def _esc(text: str) -> str:
    """User text made safe for an HTML message: shown as typed."""
    return html.escape(text, quote=False)


def _one_line(title: str) -> str:
    """Runs of whitespace, newlines too, become one space."""
    return " ".join(title.split())


def _cut(title: str, limit: int) -> str:
    title = _one_line(title)
    return title if len(title) <= limit else title[: limit - 1] + "…"


def _short(title: str) -> str:
    """The title on one line, cut to MAX_TITLE characters; not escaped."""
    return _cut(title, MAX_TITLE)


def _tg_len(text: str) -> int:
    """Length as Telegram counts it, in UTF-16 code units: a character outside
    the BMP (most emoji) is two."""
    return len(text.encode("utf-16-le")) // 2


_TAG = re.compile(r"<[^>]*>")


def _visible_len(text: str) -> int:
    """The length Telegram limits in an HTML message: of the text it shows,
    without tags and with &amp; and the like decoded, in UTF-16 units. User
    text is escaped, so every < in `text` opens a tag of ours."""
    return _tg_len(html.unescape(_TAG.sub("", text)))


def _more(hidden: int) -> str:
    return f"…and {hidden} more in TaskFlow."


def _fit(entries: Sequence[str], budget: int, total: int | None = None) -> tuple[list[str], int]:
    """The first entries that fit in `budget` visible UTF-16 units when joined
    with newlines, then "…and N more" if any are left out (of `total`, when
    there are more than `entries`); and how many entries were kept."""
    total = len(entries) if total is None else total
    if total == len(entries) and _visible_len("\n".join(entries)) <= budget:
        return list(entries), len(entries)
    room = budget - _tg_len(_more(total)) - 1  # the widest "…and N more" line
    kept, used = 0, -1  # no newline before the first entry
    for entry in entries:
        if used + 1 + _visible_len(entry) > room:
            break
        used += 1 + _visible_len(entry)
        kept += 1
    return [*entries[:kept], _more(total - kept)], kept


def _when_due(task: Task, now: datetime) -> str | None:
    """'was due 8 Dec', '18:00' (today) or '14 Dec'; `now` in the user's zone."""
    if task.due_at is None:
        return None
    due = task.due_at.astimezone(now.tzinfo)
    if due.date() < now.date():
        return f"was due {_day_month(due.date())}"
    if due.date() == now.date():
        return f"{due:%H:%M}"
    return _day_month(due.date())


def task_block(task: Task, now: datetime, project: str | None) -> str:
    """Two lines: <b>Title</b>  ·  P1, then <i>Home · 18:00 · #12</i>."""
    details = [_esc(project) if project else None, _when_due(task, now), f"#{task.id}"]
    return (
        f"<b>{_esc(_short(task.title))}</b>  ·  P{task.priority}\n"
        f"<i>{' · '.join(d for d in details if d)}</i>"
    )


_GROUPS = ("<b>🔴 Overdue</b>", "<b>📅 Today</b>", "<b>🗓 Later</b>", "<b>📌 No date</b>")


def _group_of(task: Task, now: datetime) -> int:
    if task.due_at is None:
        return 3
    due = task.due_at.astimezone(now.tzinfo).date()
    return 0 if due < now.date() else 1 if due == now.date() else 2


def _grouped(tasks: Sequence[Task], now: datetime) -> list[tuple[str, list[Task]]]:
    """The tasks by group (Overdue, Today, Later, No date), each group in the
    order given; empty groups left out."""
    groups: list[list[Task]] = [[] for _ in _GROUPS]
    for task in tasks:
        groups[_group_of(task, now)].append(task)
    return [(header, group) for header, group in zip(_GROUPS, groups, strict=True) if group]


def task_groups(tasks: Sequence[Task], now: datetime, projects: dict[int, str]) -> str:
    """The tasks under group headers, a blank line between groups."""
    return "\n\n".join(
        "\n".join([header] + [task_block(t, now, projects.get(t.project_id or 0)) for t in group])
        for header, group in _grouped(tasks, now)
    )


def _in_shown_order(tasks: Sequence[Task], now: datetime) -> list[Task]:
    return [task for _, group in _grouped(tasks, now) for task in group]


def event_line(event: ScheduleEvent, zone: tzinfo | None) -> str:
    """09:00–10:00  <b>Title</b>, in the user's zone (an event past midnight
    keeps its own times: 23:00–01:00)."""
    start, end = event.start_time.astimezone(zone), event.end_time.astimezone(zone)
    return f"{start:%H:%M}–{end:%H:%M}  <b>{_esc(_short(event.title))}</b>"


def done_buttons(tasks: Sequence[Task], view: str) -> list[list[InlineKeyboardButton]]:
    """A "✓ <title>" button for each task, BUTTONS_PER_ROW a row; pressed, it
    sends done:<id>:<view> (view: t:<page> or d). Button text is not HTML."""
    buttons = [
        InlineKeyboardButton(
            text=f"✓ {_cut(task.title, MAX_BUTTON_TITLE)}", callback_data=f"done:{task.id}:{view}"
        )
        for task in tasks
    ]
    return [buttons[i : i + BUTTONS_PER_ROW] for i in range(0, len(buttons), BUTTONS_PER_ROW)]


def _markup(rows: list[list[InlineKeyboardButton]]) -> InlineKeyboardMarkup | None:
    return InlineKeyboardMarkup(inline_keyboard=rows) if rows else None


async def _projects(session: AsyncSession, user_id: int, tasks: Sequence[Task]) -> dict[int, str]:
    ids = {t.project_id for t in tasks if t.project_id is not None}
    return await service.project_names(session, user_id, ids)


def login_request_reply(request_id: int, choices: Sequence[int]) -> Reply:
    """The question about a login (#391). The message does not tell which
    number is right: the login page shows it."""
    numbers = [
        InlineKeyboardButton(text=str(n), callback_data=f"mfa:{request_id}:{n}") for n in choices
    ]
    no = InlineKeyboardButton(text="No, it's not me", callback_data=f"mfa:{request_id}:x")
    return Reply(LOGIN_REQUEST, _markup([numbers, [no]]))


# --- replies -----------------------------------------------------------------


async def start_reply(
    session: AsyncSession,
    payload: str | None,
    *,
    telegram_user_id: int,
    chat_id: int,
    username: str | None,
) -> str:
    """The answer to /start <payload>, linking the account when the payload is
    a valid token. Commits. Without a payload: HELP for a linked account."""
    if not payload:
        linked = await service.linked_user_id(session, telegram_user_id) is not None
        return HELP if linked else NO_TOKEN
    outcome = await service.link_account(
        session, payload, telegram_user_id=telegram_user_id, chat_id=chat_id, username=username
    )
    await session.commit()
    if outcome.result is LinkResult.INVALID or outcome.email is None:
        return INVALID
    template = MOVED if outcome.result is LinkResult.MOVED else LINKED
    return template.format(account=_esc(mask_email(outcome.email)))


async def today_reply(
    session: AsyncSession, user_id: int, day: date | None = None, room: int = MAX_REPLY
) -> Reply:
    """Tasks due on `day` (today) and its events, in `room` visible units."""
    now = await service.user_now(session, user_id)
    today = await service.today(session, user_id, now, limit=MAX_TASKS, day=day)
    projects = await _projects(session, user_id, today.tasks)
    event_lines = [event_line(e, now.tzinfo) for e in today.events]
    # Room is kept for the events, up to half the message: tasks get the rest,
    # then events whatever the tasks left. Tasks are cut in the order the
    # service gives (due today first), so a long overdue list does not push
    # out today's; the kept ones are then shown by group.
    events_room = min(_visible_len("\n".join(event_lines)), room // 2)
    blocks = [task_block(t, now, projects.get(t.project_id or 0)) for t in today.tasks]
    _, shown = _fit(
        blocks,
        room - 150 - events_room,  # 150: the title and group and event headers
        total=today.total_tasks,
    )
    kept = today.tasks[:shown]
    tasks = task_groups(kept, now, projects) or "No tasks due today."
    if shown < today.total_tasks:
        tasks += "\n\n" + _more(today.total_tasks - shown)
    head = f"<b>Today, {_weekday(today.day)}</b>\n\n{tasks}\n\n<b>🗓 Events</b>\n"
    events, _ = _fit(event_lines, room - _visible_len(head))
    text = head + "\n".join(events or ["No events today."])
    return Reply(text, _markup(done_buttons(_in_shown_order(kept, now), "d")))


async def tasks_reply(session: AsyncSession, user_id: int, page: int = 0) -> Reply:
    """A page of TASKS_PAGE open tasks, grouped, groups in order across pages,
    by priority within a group (#271); a page past the last (its tasks done
    since) shows the last. One `now` serves the query and the headers."""
    now = await service.user_now(session, user_id)
    tasks, total = await service.open_tasks(
        session, user_id, now, limit=TASKS_PAGE, offset=page * TASKS_PAGE
    )
    pages = max(1, -(-total // TASKS_PAGE))
    if page >= pages:
        page = pages - 1
        tasks, total = await service.open_tasks(
            session, user_id, now, limit=TASKS_PAGE, offset=page * TASKS_PAGE
        )
    if not tasks:
        return Reply("No open tasks.")
    projects = await _projects(session, user_id, tasks)
    rows = done_buttons(_in_shown_order(tasks, now), f"t:{page}")
    if pages > 1:
        nav = [InlineKeyboardButton(text=f"{page + 1}/{pages}", callback_data=NOOP)]
        if page > 0:
            nav.insert(0, InlineKeyboardButton(text="‹", callback_data=f"tasks:{page - 1}"))
        if page < pages - 1:
            nav.append(InlineKeyboardButton(text="›", callback_data=f"tasks:{page + 1}"))
        rows.append(nav)
    return Reply(task_groups(tasks, now, projects), _markup(rows))


async def schedule_reply(session: AsyncSession, user_id: int) -> Reply:
    zone = (await service.user_now(session, user_id)).tzinfo
    events = await service.upcoming_events(session, user_id)
    if not events:
        return Reply("No events in the next 7 days.")
    # One entry per event; the first of a day carries the day's header (after
    # a blank line, but for the first day), so the cut never orphans a header.
    entries = []
    day = None
    for event in events:
        line = event_line(event, zone)
        start = event.start_time.astimezone(zone).date()
        if start != day:
            header = f"<b>{_weekday(start)}</b>"
            line = f"{header if day is None else chr(10) + header}\n{line}"
            day = start
        entries.append(line)
    # "…and N more" right under the last line, as in /today.
    return Reply("\n".join(_fit(entries, MAX_REPLY)[0]))


async def add_reply(session: AsyncSession, user_id: int, args: str | None) -> Reply:
    """Adds the task. Does not commit."""
    try:
        new = parse_add(args or "", await service.user_now(session, user_id))
    except AddCommandError as error:
        return Reply(_esc(str(error)))
    try:
        task = await service.add_task(session, user_id, new)
    except task_service.NoRoomAtEnd:
        return Reply(LIST_FULL)
    return Reply(
        f"✅ Added <b>{_esc(task.title)}</b>\n<i>{_details(task.priority, new.due_at, task.id)}</i>"
    )


def _details(
    priority: int, due_at: datetime | None, task_id: int | None = None, described: bool = False
) -> str:
    """'P1 · due Tue 15 Dec 18:00 · #42' (not escaped: nothing in it is the
    user's text); `due_at` in the user's zone."""
    details = [f"P{priority}"]
    if due_at is not None:
        details.append(f"due {_weekday(due_at.date())} {due_at:%H:%M}")
    if described:
        details.append("with a description")
    if task_id is not None:
        details.append(f"#{task_id}")
    return " · ".join(details)


# --- quick add (#203) ----------------------------------------------------------
# A message that is no command, sent or forwarded, is offered as a task: a
# draft with Create and Cancel, created only on Create.


def draft_text(draft: QuickDraft) -> str:
    """The draft as offered; its deadline in the user's zone, as parsed."""
    details = _details(draft.priority, draft.due_at, described=draft.description is not None)
    return f"📝 <b>New task?</b>\n<b>{_esc(draft.title)}</b>\n<i>{details}</i>"


def draft_markup(draft_id: int) -> InlineKeyboardMarkup:
    return InlineKeyboardMarkup(
        inline_keyboard=[
            [
                InlineKeyboardButton(text="✅ Create", callback_data=f"qd:{draft_id}:c"),
                InlineKeyboardButton(text="Cancel", callback_data=f"qd:{draft_id}:x"),
            ]
        ]
    )


async def draft_reply(session: AsyncSession, user_id: int, message: Message) -> Reply:
    """The draft of the message (its text, or a photo's caption), stored; or
    the parser's error for a bad date in the user's own text. Does not commit."""
    text = message.text or message.caption or ""
    now = await service.user_now(session, user_id)
    try:
        draft = draft_from_text(text, now, forwarded=message.forward_origin is not None)
    except AddCommandError as error:
        return Reply(_esc(str(error)))
    saved = await service.save_draft(session, user_id, message.chat.id, message.message_id, draft)
    return Reply(draft_text(draft), draft_markup(saved.id))


async def complete(session: AsyncSession, user_id: int, task_id: int) -> tuple[str, str]:
    """Mark the task done: the reply (HTML) and the short answer for a button
    press (plain text, within the 200 characters Telegram allows). Does not
    commit."""
    not_found = (f"Task #{task_id} not found.", "Not found")
    if task_id > _MAX_TASK_ID:
        return not_found
    try:
        task, was_not_done = await service.complete_task(session, user_id, task_id)
    except TaskNotFound:
        return not_found
    if was_not_done:
        return f"✅ Done: <b>{_esc(task.title)}</b>", f"✅ Done: {_short(task.title)}"
    return f"Already done: <b>{_esc(task.title)}</b>", f"Already done: {_short(task.title)}"


async def done_reply(session: AsyncSession, user_id: int, args: str | None) -> Reply:
    """/done 42 or /done #42. Does not commit."""
    match = _DONE_ARG.fullmatch((args or "").strip())
    if match is None or int(match[1]) == 0:
        return Reply(DONE_USAGE)
    text, _ = await complete(session, user_id, int(match[1]))
    return Reply(text)


async def help_reply(session: AsyncSession, user_id: int) -> Reply:
    return Reply(HELP)


async def unknown_reply(session: AsyncSession, user_id: int) -> Reply:
    return Reply(UNKNOWN)


# --- reminders (#32) ---------------------------------------------------------
# Built when the reminder is stored and sent as is, so times are absolute
# ("at 18:00"), never relative ("in an hour"): a late delivery stays true.


def _when(moment: datetime, now: datetime) -> str:
    """'18:00' today, else 'Wed 9 Dec 18:00'; both in now's zone."""
    local = moment.astimezone(now.tzinfo)
    if local.date() == now.date():
        return f"{local:%H:%M}"
    return f"{_weekday(local.date())} {local:%H:%M}"


def task_due_text(task: Task, now: datetime) -> str:
    """⏰ <b>Write report</b>, then <i>Due at 18:00 · #12</i>; `now` in the
    user's zone. HTML."""
    assert task.due_at is not None
    return (
        f"⏰ <b>{_esc(_short(task.title))}</b>\n"
        f"<i>Due at {_when(task.due_at, now)} · #{task.id}</i>"
    )


def event_start_text(event: ScheduleEvent, now: datetime) -> str:
    """📅 <b>Standup</b>, then <i>Starts at 09:00, until 09:30</i>; `now` in
    the user's zone. HTML."""
    end = event.end_time.astimezone(now.tzinfo)
    return (
        f"📅 <b>{_esc(_short(event.title))}</b>\n"
        f"<i>Starts at {_when(event.start_time, now)}, until {end:%H:%M}</i>"
    )


# --- reminder buttons (#202) --------------------------------------------------
# Built when the reminder is sent, not stored: a snooze that would land past
# the deadline or the start is left out by the time it goes out.

# Snooze lengths, in minutes, by kind: t a task deadline, e an event start.
# Five minutes for events only: their reminder comes 15 minutes before by
# default, and neither 15 minutes nor an hour would then be before the start.
SNOOZE_MINUTES = {"t": (15, 60), "e": (5, 15, 60)}
_REMINDED = {"task_due": ("t", "task_id", "due_at"), "event_start": ("e", "event_id", "start_time")}


def _snooze_label(minutes: int) -> str:
    return f"⏰ {minutes // 60} h" if minutes % 60 == 0 else f"⏰ {minutes} min"


def reminder_markup(
    type_: str, payload: dict[str, Any], now: datetime
) -> InlineKeyboardMarkup | None:
    """The buttons under a reminder: ✓ Done (tasks only) and a snooze for each
    length that ends before the deadline or start. None for other
    notifications, or a payload without the item and its time."""
    if type_ in _HABIT_DIGESTS:
        return _habit_markup(payload)
    if type_ not in _REMINDED:
        return None
    kind, id_field, time_field = _REMINDED[type_]
    try:
        item_id = int(payload[id_field])
        target = datetime.fromisoformat(payload[time_field])
    except (KeyError, TypeError, ValueError):
        return None
    if target.tzinfo is None:
        return None
    epoch = int(target.timestamp())
    row = [
        InlineKeyboardButton(
            text=_snooze_label(m), callback_data=f"snz:{kind}:{item_id}:{epoch}:{m}"
        )
        for m in SNOOZE_MINUTES[kind]
        if now + timedelta(minutes=m) < target
    ]
    if kind == "t":
        row.insert(0, InlineKeyboardButton(text="✓ Done", callback_data=f"done:{item_id}:r"))
    return _markup([row] if row else [])


def _plain(text: str) -> str:
    """An HTML text as plain text, for a button's popup answer."""
    return html.unescape(_TAG.sub("", text))


def snooze_texts(result: "Snooze", kind: str, now: datetime) -> tuple[str | None, str]:
    """What the reminder becomes (HTML; None: it stays) and the popup answer,
    for a snooze press; `now` in the user's zone."""
    title = f"<b>{_esc(_short(result.title or ''))}</b>"
    if result.outcome == "snoozed":
        assert result.at is not None
        until = f"⏰ Snoozed until {_when(result.at, now)}"
        return f"{until}: {title}", until
    if result.outcome == "too_late":
        assert result.target is not None
        return None, f"Too late to snooze: it's at {_when(result.target, now)}"
    if result.outcome == "closed":
        text = f"Already done: {title}"
    elif result.outcome == "removed":
        text = f"The deadline of {title} was removed."
    elif result.outcome == "moved_past":
        assert result.target is not None
        what = f"The deadline of {title}" if kind == "t" else title
        text = f"{what} has moved to {_when(result.target, now)}."
    elif result.outcome == "moved":
        text = (
            f"The deadline of {title} has moved: a reminder for the new one will come."
            if kind == "t"
            else f"{title} has moved: a reminder for the new time will come."
        )
    else:
        text = f"This {'task' if kind == 't' else 'event'} no longer exists."
    return text, _plain(text)


async def morning_plan_text(
    session: AsyncSession,
    user_id: int,
    day: date,
    *,
    unmarked: Sequence["HabitWithLogs"] | None = None,
) -> str:
    """The /today list of `day`, greeted, and the habits due that day not yet
    marked (#201): the morning plan. Of its own day even when it comes after
    midnight (#173). HTML."""
    habits = await habits_section(session, user_id, day, "🔁 Habits", unmarked=unmarked)
    greeting = "<b>☀️ Good morning!</b>\n\n"
    room = MAX_REPLY - _visible_len(greeting) - _visible_len(habits) - 2
    text = greeting + (await today_reply(session, user_id, day, room)).text
    return f"{text}\n\n{habits}" if habits else text


def _count(n: int, one: str, many: str) -> str:
    return f"{n} {one if n == 1 else many}"


async def evening_summary_text(
    session: AsyncSession,
    user_id: int,
    day: date,
    now: datetime,
    *,
    unmarked: Sequence["HabitWithLogs"] | None = None,
) -> str:
    """What was done on `day` and what is left; `now` in the user's zone. HTML."""
    summary = await service.day_summary(session, user_id, day, limit=MAX_TASKS)
    projects = await _projects(session, user_id, summary.open)
    # Sent once the next day has begun (an end at 00:00, or a late summary),
    # "today" is that next day, and the summed-up day is not called so (#173).
    after = now.date() > day
    next_day = "today" if after else "tomorrow"
    tomorrow = (
        f"{next_day.capitalize()}: {_count(summary.tomorrow_events, 'event', 'events')}."
        if summary.tomorrow_events
        else f"No events {next_day}."
    )
    habits = await habits_section(
        session, user_id, day, "🔁 Habits not marked", counted=True, unmarked=unmarked
    )
    # Two lists, each with half of the room the headers and habits leave.
    room = (MAX_REPLY - 200 - _visible_len(habits)) // 2
    done, _ = _fit(
        [f"✓ {_esc(_short(t.title))}" for t in summary.done], room, total=summary.done_total
    )
    left, _ = _fit(
        [task_block(t, now, projects.get(t.project_id or 0)) for t in summary.open],
        room,
        total=summary.open_total,
    )
    return "\n".join(
        [
            f"<b>🌙 Evening summary, {_weekday(day)}</b>",
            "",
            f"<b>✅ Done ({summary.done_total})</b>",
            *(done or ["Nothing marked done."]),
            "",
            f"<b>⏳ Still open ({summary.open_total})</b>",
            *(left or ["Nothing left from the day." if after else "Nothing left for today."]),
            *([habits, ""] if habits else []),
            "",
            f"<i>{tomorrow}</i>",
        ]
    )


async def publish_commands(bot: Bot) -> None:
    """Set the command menu Telegram shows, in private chats only (the bot ignores
    commands elsewhere). A failure is logged, not raised:
    the commands work without the menu."""
    try:
        await bot.set_my_commands(COMMANDS, scope=BotCommandScopeAllPrivateChats())
    except TelegramAPIError:
        logger.exception("Could not set the bot's command menu")


async def publish_description(bot: Bot) -> None:
    """Set DESCRIPTION and SHORT_DESCRIPTION. A failure is logged, not
    raised, and does not stop the other: the bot works without them."""
    try:
        await bot.set_my_description(DESCRIPTION)
    except TelegramAPIError:
        logger.exception("Could not set the bot's description")
    try:
        await bot.set_my_short_description(SHORT_DESCRIPTION)
    except TelegramAPIError:
        logger.exception("Could not set the bot's short description")


async def publish_menu_button(bot: Bot) -> None:
    """Make the button beside the message field open the site as a Mini App
    (#204). Telegram takes only https addresses, so on any other the button is
    reset to the default. A failure is logged, not raised."""
    button = (
        MenuButtonWebApp(text="TaskFlow", web_app=WebAppInfo(url=settings.APP_URL))
        if settings.APP_URL.startswith("https://")
        else MenuButtonDefault()
    )
    try:
        await bot.set_chat_menu_button(menu_button=button)
    except TelegramAPIError:
        logger.exception("Could not set the bot's menu button")


def _chat_of(update: Update) -> tuple[int, str] | None:
    """The id and type of the chat an update came from (message or button)."""
    if update.message is not None:
        return update.message.chat.id, update.message.chat.type
    callback = update.callback_query
    if callback is not None and callback.message is not None:
        return callback.message.chat.id, callback.message.chat.type
    return None


async def _edit(bot: Bot, message: MaybeInaccessibleMessageUnion, reply: Reply) -> None:
    """Show `reply` in place of the message a button was under. A refusal is
    logged, not raised: the press already did what it was for, and "message is
    not modified" (the list looks the same) or a message too old to edit is
    nothing the user can act on."""
    try:
        await bot.edit_message_text(
            text=reply.text,
            chat_id=message.chat.id,
            message_id=message.message_id,
            parse_mode=HTML,
            reply_markup=reply.markup,
        )
    except TelegramAPIError as error:
        if isinstance(error, TelegramBadRequest) and "message is not modified" in str(error):
            return
        logger.warning("Could not update message %s", message.message_id, exc_info=True)


# --- habits (#201) -------------------------------------------------------------
# hab:<habit id>:<YYYYMMDD>:<l|k>: a tap on a habit for that day, the day of
# the message it is under (yesterday's evening summary marks yesterday). l
# redraws the /habits list, k only the button (under a digest or a reminder).
# habv:<l|w>: the /habits list or its last 7 days, for the user's today.

MAX_HABIT_BUTTONS = 40
_HABIT_DATA = re.compile(r"hab:([1-9][0-9]{0,9}):([0-9]{8}):([lk])")
_HABIT_VIEW = re.compile(r"habv:([lw])")
NO_HABITS = "No habits yet. Add them on the Habits page in TaskFlow."
HABIT_GONE = "This habit no longer exists."
HABIT_ARCHIVED = "This habit is archived."
MAX_NOT_TODAY = 300  # characters of the "Not today" line


def _day_data(day: date) -> str:
    return f"{day:%Y%m%d}"


def _data_day(text: str) -> date | None:
    try:
        return datetime.strptime(text, "%Y%m%d").date()
    except ValueError:
        return None


def _amount(count: int, target: int) -> str:
    return f" {count}/{target}" if target > 1 else ""


def habit_label(name: str, count: int, target: int) -> str:
    """'✅ Read', '⬜ Water 3/8': a habit's button. Not HTML."""
    mark = "✅" if count >= target else "⬜"
    return f"{mark} {_cut(name, MAX_BUTTON_TITLE)}{_amount(count, target)}"


def habit_button(
    habit_id: int, name: str, count: int, target: int, day: date, view: str
) -> InlineKeyboardButton:
    return InlineKeyboardButton(
        text=habit_label(name, count, target),
        callback_data=f"hab:{habit_id}:{_day_data(day)}:{view}",
    )


def _rows(buttons: Sequence[InlineKeyboardButton]) -> list[list[InlineKeyboardButton]]:
    return [list(buttons[i : i + BUTTONS_PER_ROW]) for i in range(0, len(buttons), BUTTONS_PER_ROW)]


def streak_text(current: int, unit: "StreakUnit") -> str | None:
    """'🔥 5 days', '🔥 1 week'; None without a streak."""
    if current <= 0:
        return None
    return f"🔥 {_count(current, unit.value, unit.value + 's')}"


def _habit_line(habit: "HabitWithLogs") -> str:
    day = habit.day
    parts = [
        f"{'✅' if day.done else '⬜'} {_esc(_short(habit.name))}{_amount(day.count, habit.target)}"
    ]
    if habit.frequency_type == "weekly_count":
        parts.append(f"{day.week_done}/{day.week_target} this week")
    streak = streak_text(habit.current_streak, habit.streak_unit)
    if streak:
        parts.append(streak)
    return " · ".join(parts)


HABITS_ROOM = 1000  # visible units of the habits in a digest
# Notifications with a button per unmarked habit (#201).
_HABIT_DIGESTS = ("evening_summary", "habit_reminder")


async def unmarked_habits(session: AsyncSession, user_id: int, day: date) -> list["HabitWithLogs"]:
    """The habits still to do on `day` (habits_service.unmarked_for_day). A
    digest gets them once and builds its text and its buttons from them (#279)."""
    from app.modules.habits import service as habits_service

    return await habits_service.unmarked_for_day(session, user_id, day)


def digest_habits(habits: Sequence["HabitWithLogs"]) -> list[dict[str, Any]]:
    """The habits a digest's buttons mark, as stored in its payload: the
    unmarked ones, at most MAX_HABIT_BUTTONS."""
    return [
        {"id": h.id, "name": h.name, "count": h.day.count, "target": h.target}
        for h in habits[:MAX_HABIT_BUTTONS]
    ]


async def habits_section(
    session: AsyncSession,
    user_id: int,
    day: date,
    title: str,
    *,
    counted: bool = False,
    unmarked: Sequence["HabitWithLogs"] | None = None,
) -> str:
    """'<b>title</b>' ('<b>title (2)</b>' if counted), then a line a habit due
    on `day` and not done (`unmarked`, read if not given); "" without any.
    Within HABITS_ROOM. HTML."""
    habits = unmarked if unmarked is not None else await unmarked_habits(session, user_id, day)
    if not habits:
        return ""
    head = f"<b>{title} ({len(habits)})</b>" if counted else f"<b>{title}</b>"
    lines, _ = _fit(
        [f"⬜ {_esc(_short(h.name))}{_amount(h.day.count, h.target)}" for h in habits],
        HABITS_ROOM - _visible_len(head) - 1,
    )
    return "\n".join([head, *lines])


async def habit_reminder_text(
    session: AsyncSession,
    user_id: int,
    day: date,
    now: datetime,
    *,
    unmarked: Sequence["HabitWithLogs"] | None = None,
) -> str:
    """The habits due on `day` and not yet marked: the habit reminder; `now`
    in the user's zone. Sent within the grace after midnight, it is about
    the day before, and names it (#279). HTML."""
    title = "🔁 Habits left for " + ("today" if now.date() == day else _weekday(day))
    return await habits_section(session, user_id, day, title, counted=True, unmarked=unmarked)


def _habit_markup(payload: dict[str, Any]) -> InlineKeyboardMarkup | None:
    try:
        day = date.fromisoformat(payload["day"])
        buttons = [
            habit_button(int(h["id"]), str(h["name"]), int(h["count"]), int(h["target"]), day, "k")
            for h in (payload.get("habits") or [])[:MAX_HABIT_BUTTONS]
        ]
    except (KeyError, TypeError, ValueError):
        return None
    return _markup(_rows(buttons))


async def _redrawn(
    session: AsyncSession, user_id: int, markup: InlineKeyboardMarkup, day: date
) -> InlineKeyboardMarkup | None:
    """The habit buttons of `day` under a digest, each drawn from the
    database: a quick earlier tap whose edit has not reached this message
    yet shows too, so the next tap does not undo it. A habit that can no
    longer be marked (deleted, archived) loses its button; others stay."""
    from app.modules.habits import service as habits_service

    current = {h.id: h for h in await habits_service.habits_for_day(session, user_id, day)}
    rows = []
    for row in markup.inline_keyboard:
        kept = []
        for button in row:
            found = _HABIT_DATA.fullmatch(button.callback_data or "")
            if found is None or found[3] != "k" or _data_day(found[2]) != day:
                kept.append(button)
            elif (habit := current.get(int(found[1]))) is not None:
                kept.append(
                    habit_button(habit.id, habit.name, habit.day.count, habit.target, day, "k")
                )
        if kept:
            rows.append(kept)
    return _markup(rows)


async def habits_reply(session: AsyncSession, user_id: int, day: date | None = None) -> Reply:
    """The habits of `day` (the user's today if not given): each due one with
    its marks and streak and a button that marks it, those not due that day
    on one line, and a button to the last 7 days."""
    from app.modules.habits import service as habits_service

    habits = await habits_service.habits_for_day(session, user_id, day)
    if not habits:
        return Reply(NO_HABITS)
    day = habits[0].day.date
    due = [h for h in habits if h.day.scheduled]
    off = [h.name for h in habits if not h.day.scheduled]
    head = f"<b>🔁 Habits, {_weekday(day)}</b>"
    foot = (
        f"<i>Not today: {_esc(_cut(', '.join(_one_line(n) for n in off), MAX_NOT_TODAY))}</i>"
        if off
        else ""
    )
    lines, shown = _fit(
        [_habit_line(h) for h in due],
        MAX_REPLY - _visible_len(head) - _visible_len(foot) - 4,
    )
    text = "\n\n".join(part for part in (head, "\n".join(lines), foot) if part)
    kept = due[: min(shown, MAX_HABIT_BUTTONS)]
    buttons = [habit_button(h.id, h.name, h.day.count, h.target, day, "l") for h in kept]
    week = InlineKeyboardButton(text="📅 Week", callback_data="habv:w")
    return Reply(text, _markup([*_rows(buttons), [week]]))


def _week_line(habit: "HabitWithLogs", days: Sequence[date], zone: tzinfo) -> str:
    """'✅⬜✅✅✅▫️✅  Read · 🔥 3 days': done, missed, or not due, oldest first.
    A day before the habit was created (in `zone`, the user's) or first
    marked, whichever is earlier, is not due, and neither is any day of an
    "N times a week" habit: its week shows its count instead,
    '▫️✅▫️▫️✅▫️▫️  Gym · 2/3 this week' (#279)."""
    from app.modules.habits.models import HabitFrequency
    from app.modules.habits.schedule import HabitSchedule

    schedule = HabitSchedule(habit.frequency_type, habit.frequency_value)
    weekly = habit.frequency_type is HabitFrequency.WEEKLY_COUNT
    # As in History: the days start when the habit was made, or at a mark
    # backdated before that.
    start = min([habit.created_at.astimezone(zone).date(), *(log.log_date for log in habit.logs)])
    done = {log.log_date for log in habit.logs if log.count >= habit.target}
    marks = "".join(
        "✅"
        if d in done
        else "⬜"
        if not weekly and d >= start and schedule.is_scheduled(d)
        else "▫️"
        for d in days
    )
    parts = [f"{marks}  {_esc(_short(habit.name))}"]
    if weekly:
        parts.append(f"{habit.day.week_done}/{habit.day.week_target} this week")
    streak = streak_text(habit.current_streak, habit.streak_unit)
    if streak:
        parts.append(streak)
    return " · ".join(parts)


async def habits_week_reply(session: AsyncSession, user_id: int) -> Reply:
    """Each habit's last 7 days, ending the user's today, and a button back."""
    from app.modules.habits import service as habits_service

    habits = await habits_service.habits_for_day(session, user_id)
    back = _markup([[InlineKeyboardButton(text="← Today", callback_data="habv:l")]])
    if not habits:
        return Reply(NO_HABITS, back)
    today = habits[0].day.date
    zone = (await service.user_now(session, user_id)).tzinfo
    assert zone is not None
    days = [today - timedelta(days=back) for back in range(6, -1, -1)]
    head = f"<b>📅 Habits, last 7 days</b>\n<code>{' '.join(f'{d:%a}'[:2] for d in days)}</code>"
    lines, _ = _fit([_week_line(h, days, zone) for h in habits], MAX_REPLY - _visible_len(head) - 1)
    return Reply("\n".join([head, *lines]), back)


async def tap_reply(
    session: AsyncSession, user_id: int, habit_id: int, day: date
) -> tuple[str, "Tap | None"]:
    """Tap the habit on `day`: the popup answer, and the tap (None when it
    was refused). Plain text."""
    from app.modules.habits import service as habits_service
    from app.modules.habits.service import TapOutcome

    if habit_id > _MAX_TASK_ID:
        return HABIT_GONE, None
    try:
        tap = await habits_service.tap_habit(session, user_id, habit_id, day)
    except habits_service.HabitNotFound:
        return HABIT_GONE, None
    except habits_service.HabitArchived:
        return HABIT_ARCHIVED, None
    except (habits_service.FutureDate, habits_service.TooEarly):
        return "That day can't be marked.", None
    name = _cut(tap.name, MAX_BUTTON_TITLE)
    if tap.outcome is TapOutcome.ALREADY:
        return f"Already marked: {name}", tap
    if tap.outcome is TapOutcome.NOTHING:
        return f"Not marked: {name}", tap
    if tap.count >= tap.target:
        return f"✓ {name}", tap
    if tap.target > 1:
        return f"{name}: {tap.count}/{tap.target}", tap
    return f"Unmarked: {name}", tap


async def _edit_buttons(
    bot: Bot, message: MaybeInaccessibleMessageUnion, markup: InlineKeyboardMarkup | None
) -> None:
    """Show `markup` under the message a button was under; its text stays.
    A refusal is logged, as in _edit."""
    try:
        await bot.edit_message_reply_markup(
            chat_id=message.chat.id, message_id=message.message_id, reply_markup=markup
        )
    except TelegramAPIError as error:
        if isinstance(error, TelegramBadRequest) and "message is not modified" in str(error):
            return
        logger.warning("Could not update the buttons of %s", message.message_id, exc_info=True)


# --- dispatcher --------------------------------------------------------------


def create_dispatcher(sessions: async_sessionmaker[AsyncSession]) -> Dispatcher:
    """A dispatcher with the bot's handlers; `sessions` opens a database
    session per update."""
    # Here, not at the top: reminders.service imports this module, and so
    # does mfa.service, through the emails.
    from app.modules.mfa import service as mfa
    from app.modules.reminders import service as reminders

    router = Router(name="telegram")
    private = F.chat.type == ChatType.PRIVATE
    # A command is the user's own message: a forwarded text is someone
    # else's, even when it starts with a command, and gets a draft (#290).
    own = private & F.forward_origin.is_(None)

    async def answer(
        message: Message,
        build: Callable[[AsyncSession, int], Awaitable[Reply]],
        *,
        as_reply: bool = False,
    ) -> None:
        """Answer with what `build` replies for the sender's linked user, then
        commit (a write, or user settings created on first read). `as_reply`
        quotes the message, if it still exists."""
        if message.from_user is None:  # a channel post; not in a private chat, but typed so
            return
        async with sessions() as session:
            user_id = await service.linked_user_id(session, message.from_user.id)
            if user_id is None:
                reply = Reply(NOT_LINKED)
            else:
                reply = await build(session, user_id)
                await session.commit()
        quote = (
            ReplyParameters(message_id=message.message_id, allow_sending_without_reply=True)
            if as_reply
            else None
        )
        await message.answer(
            reply.text, parse_mode=HTML, reply_markup=reply.markup, reply_parameters=quote
        )

    @router.message(CommandStart(), own)
    async def on_start(message: Message, command: CommandObject) -> None:
        user = message.from_user
        if user is None:
            return
        async with sessions() as session:
            reply = await start_reply(
                session,
                command.args.strip() if command.args else None,
                telegram_user_id=user.id,
                chat_id=message.chat.id,
                username=user.username,
            )
        await message.answer(reply, parse_mode=HTML)

    @router.message(Command("help"), own)
    async def on_help(message: Message) -> None:
        await answer(message, help_reply)

    @router.message(Command("today"), own)
    async def on_today(message: Message) -> None:
        await answer(message, today_reply)

    @router.message(Command("tasks"), own)
    async def on_tasks(message: Message) -> None:
        await answer(message, tasks_reply)

    @router.message(Command("schedule"), own)
    async def on_schedule(message: Message) -> None:
        await answer(message, schedule_reply)

    @router.message(Command("habits"), own)
    async def on_habits(message: Message) -> None:
        await answer(message, habits_reply)

    @router.message(Command("add"), own)
    async def on_add(message: Message, command: CommandObject) -> None:
        await answer(message, lambda session, user_id: add_reply(session, user_id, command.args))

    @router.message(Command("done"), own)
    async def on_done(message: Message, command: CommandObject) -> None:
        await answer(message, lambda session, user_id: done_reply(session, user_id, command.args))

    @router.message(private)  # last: anything the handlers above did not take
    async def on_other(message: Message) -> None:
        text = message.text or message.caption
        if not text and message.media_group_id is not None:
            # A photo of an album without the caption: the album's draft
            # comes from the one that has it.
            return
        command = message.forward_origin is None and (message.text or "").startswith("/")
        if not text or not text.strip() or command:
            # A command the bot does not know, or a sticker, a voice message...
            # A forwarded text is someone else's, never a command (#290):
            # the command handlers above take only the user's own messages.
            await answer(message, unknown_reply)
            return
        await answer(
            message, lambda session, user_id: draft_reply(session, user_id, message), as_reply=True
        )

    @router.callback_query(F.message.chat.type == ChatType.PRIVATE)
    async def on_button(callback: CallbackQuery, bot: Bot) -> None:
        data = callback.data or ""
        draft = _DRAFT_DATA.fullmatch(data)
        if draft is not None and callback.message is not None:
            await on_draft(callback, bot, int(draft[1]), create=draft[2] == "c")
            return
        login = _LOGIN_DATA.fullmatch(data)
        if login is not None and callback.message is not None:
            await on_login(callback, bot, int(login[1]), login[2])
            return
        snooze = _SNOOZE_DATA.fullmatch(data)
        if snooze is not None and int(snooze[4]) in SNOOZE_MINUTES[snooze[1]]:
            await on_snooze(callback, bot, snooze)
            return
        habit = _HABIT_DATA.fullmatch(data)
        habit_view = _HABIT_VIEW.fullmatch(data)
        if (habit is not None or habit_view is not None) and callback.message is not None:
            await on_habit(callback, bot, habit, habit_view)
            return
        done = _DONE_DATA.fullmatch(data)
        page = _PAGE_DATA.fullmatch(data)
        if (done is None and page is None) or callback.message is None:
            await callback.answer()  # NOOP, or data from no button of ours
            return
        text, short, view = None, None, None
        async with sessions() as session:
            user_id = await service.linked_user_id(session, callback.from_user.id)
            if user_id is None:
                text = NOT_LINKED
            elif page is not None:
                view = await tasks_reply(session, user_id, int(page[1]))
                await session.commit()
            else:
                assert done is not None
                text, short = await complete(session, user_id, int(done[1]))
                await session.commit()
                if done[2] is not None:
                    view = await tasks_reply(session, user_id, int(done[2]))
                elif done[3] is not None:
                    view = await today_reply(session, user_id)
                elif done[4] is not None:
                    # Under a reminder (#202): it now says what happened,
                    # without the buttons.
                    view = Reply(text)
        # The change is committed: a refused answer (the query is too old) must
        # not turn the result below into "Something went wrong".
        with suppress(TelegramAPIError):
            await callback.answer(short)
        if view is not None:
            await _edit(bot, callback.message, view)
        elif text is not None:
            # A list sent before #200 (done:<id>): a new message, the list stays.
            await bot.send_message(callback.message.chat.id, text, parse_mode=HTML)

    async def on_login(callback: CallbackQuery, bot: Bot, request_id: int, pressed: str) -> None:
        """An answer to the question about a login (#391). The login page
        gets the token, when it next asks; the bot never sees it."""
        assert callback.message is not None
        answer, link = mfa.TelegramAnswer.GONE, ""
        async with sessions() as session:
            if request_id <= INT_MAX:  # else a forged id: no request has it
                number = None if pressed == "x" else int(pressed)
                answer = await mfa.answer_telegram(
                    session, callback.from_user.id, request_id, number
                )
                await session.commit()
                link = await mfa.password_link(session, callback.from_user.id)
        gone = answer is mfa.TelegramAnswer.GONE
        with suppress(TelegramAPIError):  # stored already: see on_button
            await callback.answer(LOGIN_GONE if gone else None)
        if gone:
            # The text stays: a double tap must not write over "confirmed".
            await _edit_buttons(bot, callback.message, None)
            return
        text = {
            mfa.TelegramAnswer.APPROVED: LOGIN_CONFIRMED,
            mfa.TelegramAnswer.DENIED: LOGIN_DENIED,
            mfa.TelegramAnswer.WRONG_NUMBER: LOGIN_WRONG_NUMBER,
        }[answer]
        await _edit(bot, callback.message, Reply(text.format(link=_esc(link))))

    async def on_draft(callback: CallbackQuery, bot: Bot, draft_id: int, *, create: bool) -> None:
        """Create or Cancel under a draft (#203). The draft is gone after
        either: a second press, or one under a draft a week old, answers
        DRAFT_GONE and changes nothing."""
        assert callback.message is not None
        short: str | None = NOT_LINKED
        view: Reply | None = None
        new_message: str | None = None
        reaction: tuple[int, int] | None = None
        async with sessions() as session:
            user_id = await service.linked_user_id(session, callback.from_user.id)
            if user_id is not None and draft_id > _MAX_TASK_ID:
                short = DRAFT_GONE  # a forged id: no draft has it (#290)
            elif user_id is not None and not create:
                dropped = await service.drop_draft(session, user_id, draft_id)
                await session.commit()
                short, view = (None, Reply(CANCELLED)) if dropped else (DRAFT_GONE, None)
            elif user_id is not None:
                try:
                    created = await service.create_from_draft(session, user_id, draft_id)
                except task_service.NoRoomAtEnd:
                    short, new_message = None, LIST_FULL
                else:
                    # Before the commit: get_settings may create the row (#290).
                    zone = (await service.user_now(session, user_id)).tzinfo
                    await session.commit()
                    if created is None:
                        short = DRAFT_GONE
                    else:
                        task, draft = created
                        due = task.due_at.astimezone(zone) if task.due_at is not None else None
                        details = _details(task.priority, due, task.id)
                        short = "Created"
                        view = Reply(f"✅ Created: <b>{_esc(task.title)}</b>\n<i>{details}</i>")
                        reaction = (draft.chat_id, draft.source_message_id)
        with suppress(TelegramAPIError):  # stored already: see on_button
            await callback.answer(short)
        if view is not None:
            await _edit(bot, callback.message, view)
        if new_message is not None:
            await bot.send_message(callback.message.chat.id, new_message, parse_mode=HTML)
        if reaction is not None:
            # The task is created: a message deleted meanwhile, or reactions
            # turned off, leave it without the mark, nothing more.
            with suppress(TelegramAPIError):
                await bot.set_message_reaction(
                    chat_id=reaction[0],
                    message_id=reaction[1],
                    reaction=[ReactionTypeEmoji(emoji=CREATED_REACTION)],
                )

    async def on_snooze(callback: CallbackQuery, bot: Bot, data: re.Match[str]) -> None:
        assert callback.message is not None
        kind, item_id = data[1], int(data[2])
        edit: str | None = None
        short: str | None = None
        not_linked = False
        async with sessions() as session:
            user_id = await service.linked_user_id(session, callback.from_user.id)
            if user_id is None:
                not_linked = True  # a message, as Done under a reminder (#277)
            else:
                if item_id > _MAX_TASK_ID:  # a forged id: no task or event has it
                    result = reminders.Snooze(reminders.SnoozeOutcome.GONE)
                else:
                    result = await reminders.snooze(
                        session,
                        user_id,
                        kind,
                        item_id,
                        datetime.fromtimestamp(int(data[3]), UTC),
                        int(data[4]),
                        callback.message.message_id,
                    )
                await session.commit()
                now = await service.user_now(session, user_id)
                edit, short = snooze_texts(result, kind, now)
        with suppress(TelegramAPIError):  # stored already: see on_button
            await callback.answer(short)
        if edit is not None:
            await _edit(bot, callback.message, Reply(edit))
        if not_linked:
            await bot.send_message(callback.message.chat.id, NOT_LINKED, parse_mode=HTML)

    async def on_habit(
        callback: CallbackQuery,
        bot: Bot,
        habit: re.Match[str] | None,
        habit_view: re.Match[str] | None,
    ) -> None:
        assert callback.message is not None
        day = _data_day(habit[2]) if habit is not None else None
        if habit is not None and day is None:
            await callback.answer()  # no day anyone was shown
            return
        short: str | None = NOT_LINKED
        view = None
        buttons, edit_buttons = None, False
        async with sessions() as session:
            user_id = await service.linked_user_id(session, callback.from_user.id)
            if user_id is not None:
                short = None
                if habit is not None:
                    assert day is not None
                    short, _ = await tap_reply(session, user_id, int(habit[1]), day)
                    await session.commit()
                    markup = getattr(callback.message, "reply_markup", None)
                    if habit[3] == "l":
                        view = await habits_reply(session, user_id, day)
                    elif isinstance(markup, InlineKeyboardMarkup):
                        buttons = await _redrawn(session, user_id, markup, day)
                        edit_buttons = True
                elif habit_view is not None and habit_view[1] == "w":
                    view = await habits_week_reply(session, user_id)
                else:
                    view = await habits_reply(session, user_id)
                await session.commit()
        with suppress(TelegramAPIError):  # stored already: see on_button
            await callback.answer(short)
        if view is not None:
            await _edit(bot, callback.message, view)
        elif edit_buttons:
            await _edit_buttons(bot, callback.message, buttons)

    @router.errors()
    async def on_error(event: ErrorEvent, bot: Bot) -> bool:
        """#159: tell the user something failed instead of staying silent."""
        logger.error("Telegram update %s failed", event.update.update_id, exc_info=event.exception)
        chat = _chat_of(event.update)
        if chat is None or chat[1] != ChatType.PRIVATE:
            return True
        try:
            if event.update.callback_query is not None:
                with suppress(TelegramAPIError):  # already answered, or too old
                    await bot.answer_callback_query(event.update.callback_query.id)
            await bot.send_message(chat[0], SOMETHING_WRONG)
        except Exception:
            logger.exception(
                "Could not tell the user that update %s failed", event.update.update_id
            )
        return True  # handled: the dispatcher does not raise it again

    dispatcher = Dispatcher()
    dispatcher.include_router(router)
    return dispatcher
