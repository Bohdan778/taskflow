"""The Telegram bot's handlers: /start <token> linking (#30), the task and
schedule commands (#31) and an answer instead of silence when a handler
fails (#159). Thin: the telegram service decides; the replies are here.

Only private chats: a link opened in a group would tie the group to nobody
in particular, so /start there is ignored and the token stays usable; the
other commands would show one person's tasks to the whole group.

Every command acts for the TaskFlow user linked to the sender's Telegram
id (an unlinked sender gets NOT_LINKED), and shows days and times in that
user's timezone. Replies are plain text, within Telegram's 4096 UTF-16 units:
lists are capped and long titles shortened."""

import logging
import re
from collections.abc import Awaitable, Callable, Sequence
from contextlib import suppress
from dataclasses import dataclass
from datetime import date, datetime, tzinfo

from aiogram import Bot, Dispatcher, F, Router
from aiogram.enums import ChatType
from aiogram.exceptions import TelegramAPIError
from aiogram.filters import Command, CommandObject, CommandStart
from aiogram.types import (
    BotCommand,
    BotCommandScopeAllPrivateChats,
    CallbackQuery,
    ErrorEvent,
    InlineKeyboardButton,
    InlineKeyboardMarkup,
    Message,
    Update,
)
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.modules.schedule.models import ScheduleEvent
from app.modules.tasks import service as task_service
from app.modules.tasks.models import Task
from app.modules.tasks.service import TaskNotFound
from app.modules.telegram import service
from app.modules.telegram.add_command import AddCommandError, parse_add
from app.modules.telegram.service import LinkResult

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
DONE_USAGE = "Usage: /done <task id>, e.g. /done 42. Task ids are shown in /today and /tasks."
HELP = "\n".join(
    [
        "What I can do:",
        "/today - tasks due today or overdue, and today's events",
        "/tasks - your open tasks, the most important first",
        "/add <title> [!1-!5] [today|tomorrow|DD.MM|YYYY-MM-DD] [HH:MM] - add a task, "
        "e.g. /add Write report !1 tomorrow 18:00",
        "/done <task id> - mark a task done; or press ✓ #<id> under a list",
        "/schedule - your events in the next 7 days",
        "/help - this list",
    ]
)
COMMANDS = [
    BotCommand(command="today", description="Tasks due today and today's events"),
    BotCommand(command="tasks", description="Open tasks, the most important first"),
    BotCommand(command="add", description="Add a task: /add <title> [!1-!5] [date] [time]"),
    BotCommand(command="done", description="Mark a task done: /done <task id>"),
    BotCommand(command="schedule", description="Events in the next 7 days"),
    BotCommand(command="help", description="What the bot can do"),
]

# What Telegram shows in an empty chat with the bot (at most 512 characters)
# and in its profile (at most 120). Set from here at start, so the real bot
# and a test one say the same; BotFather keeps the name, username and photo.
DESCRIPTION = (
    "TaskFlow in Telegram: today's tasks and events, adding and finishing "
    "tasks, and reminders before deadlines and events.\n\n"
    "To connect your account, open TaskFlow, go to Settings → Telegram and "
    "press Connect Telegram. The link brings you back here."
)
SHORT_DESCRIPTION = "Your TaskFlow tasks, schedule and reminders in Telegram."

MAX_TASKS = 20  # at most this many task lines (and Done buttons) in /today and /tasks
# Telegram refuses a message over 4096 UTF-16 code units (see _tg_len): lists
# stop short of this length, the rest counted in "…and N more in TaskFlow.".
MAX_REPLY = 4000
MAX_TITLE = 100  # characters of a title in a list line
BUTTONS_PER_ROW = 4
# tasks.id is a 4-byte integer: a larger id is no task, and would fail in SQL.
_MAX_TASK_ID = 2**31 - 1
_DONE_ARG = re.compile(r"#?([0-9]+)")
_DONE_DATA = re.compile(r"done:([1-9][0-9]*)")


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


def _short(title: str) -> str:
    """The title on one line (runs of whitespace, newlines too, become one
    space), cut to MAX_TITLE characters."""
    title = " ".join(title.split())
    return title if len(title) <= MAX_TITLE else title[: MAX_TITLE - 1] + "…"


def _tg_len(text: str) -> int:
    """Length as Telegram counts it, in UTF-16 code units: a character outside
    the BMP (most emoji) is two."""
    return len(text.encode("utf-16-le")) // 2


def _more(hidden: int) -> str:
    return f"…and {hidden} more in TaskFlow."


def _fit(entries: Sequence[str], budget: int, total: int | None = None) -> tuple[list[str], int]:
    """The first entries that fit in `budget` UTF-16 units when joined with
    newlines, then "…and N more" if any are left out (of `total`, when there
    are more than `entries`); and how many entries were kept."""
    total = len(entries) if total is None else total
    if total == len(entries) and _tg_len("\n".join(entries)) <= budget:
        return list(entries), len(entries)
    room = budget - _tg_len(_more(total)) - 1  # the widest "…and N more" line
    kept, used = 0, -1  # no newline before the first entry
    for entry in entries:
        if used + 1 + _tg_len(entry) > room:
            break
        used += 1 + _tg_len(entry)
        kept += 1
    return [*entries[:kept], _more(total - kept)], kept


def task_line(task: Task, now: datetime) -> str:
    """#12 P1 Title · due 18:00 (today) / · due 9 Dec / · overdue since 7 Dec;
    `now` is in the user's zone."""
    line = f"#{task.id} P{task.priority} {_short(task.title)}"
    if task.due_at is None:
        return line
    due = task.due_at.astimezone(now.tzinfo)
    if due.date() == now.date():
        return f"{line} · due {due:%H:%M}"
    if due.date() > now.date():
        return f"{line} · due {_day_month(due.date())}"
    return f"{line} · overdue since {_day_month(due.date())}"


def event_line(event: ScheduleEvent, zone: tzinfo | None) -> str:
    """09:00–10:00 Title, in the user's zone (an event past midnight keeps its
    own times: 23:00–01:00)."""
    start, end = event.start_time.astimezone(zone), event.end_time.astimezone(zone)
    return f"{start:%H:%M}–{end:%H:%M} {_short(event.title)}"


def done_buttons(tasks: Sequence[Task]) -> InlineKeyboardMarkup | None:
    """A ✓ #<id> button for each task (at most MAX_TASKS), BUTTONS_PER_ROW a row."""
    buttons = [
        InlineKeyboardButton(text=f"✓ #{task.id}", callback_data=f"done:{task.id}")
        for task in tasks[:MAX_TASKS]
    ]
    if not buttons:
        return None
    rows = [buttons[i : i + BUTTONS_PER_ROW] for i in range(0, len(buttons), BUTTONS_PER_ROW)]
    return InlineKeyboardMarkup(inline_keyboard=rows)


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
    return template.format(account=mask_email(outcome.email))


async def today_reply(session: AsyncSession, user_id: int, day: date | None = None) -> Reply:
    now = await service.user_now(session, user_id)
    today = await service.today(session, user_id, limit=MAX_TASKS, day=day)
    event_lines = [event_line(e, now.tzinfo) for e in today.events]
    # Room is kept for the events, up to half the message: tasks get the rest,
    # then events whatever the tasks left.
    events_room = min(_tg_len("\n".join(event_lines)), MAX_REPLY // 2)
    tasks, shown = _fit(
        [task_line(t, now) for t in today.tasks],
        MAX_REPLY - 100 - events_room,  # 100: the headers and "No events today."
        total=today.total_tasks,
    )
    head = "\n".join(
        [
            f"Today, {_weekday(today.day)}",
            "",
            "Tasks",
            *(tasks or ["Nothing due today."]),
            "",
            "Events",
            "",  # the events follow this newline
        ]
    )
    events, _ = _fit(event_lines, MAX_REPLY - _tg_len(head))
    text = head + "\n".join(events or ["No events today."])
    return Reply(text, done_buttons(today.tasks[:shown]))


async def tasks_reply(session: AsyncSession, user_id: int) -> Reply:
    now = await service.user_now(session, user_id)
    tasks, total = await service.open_tasks(session, user_id, limit=MAX_TASKS)
    if not tasks:
        return Reply("No open tasks.")
    lines, shown = _fit([task_line(t, now) for t in tasks], MAX_REPLY, total=total)
    return Reply("\n".join(lines), done_buttons(tasks[:shown]))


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
            header = _weekday(start) if day is None else f"\n{_weekday(start)}"
            line = f"{header}\n{line}"
            day = start
        entries.append(line)
    # "…and N more" right under the last line, as in /today and /tasks.
    return Reply("\n".join(_fit(entries, MAX_REPLY)[0]))


async def add_reply(session: AsyncSession, user_id: int, args: str | None) -> Reply:
    """Adds the task. Does not commit."""
    try:
        new = parse_add(args or "", await service.user_now(session, user_id))
    except AddCommandError as error:
        return Reply(str(error))
    try:
        task = await service.add_task(session, user_id, new)
    except task_service.NoRoomAtEnd:
        return Reply(LIST_FULL)
    text = f"Added #{task.id}: {task.title} · P{task.priority}"
    if new.due_at is not None:
        text += f" · due {_weekday(new.due_at.date())} {new.due_at:%H:%M}"
    return Reply(text)


async def complete(session: AsyncSession, user_id: int, task_id: int) -> tuple[str, str]:
    """Mark the task done: the reply and the short answer for a button press.
    Does not commit."""
    not_found = (f"Task #{task_id} not found.", "Not found")
    if task_id > _MAX_TASK_ID:
        return not_found
    try:
        task, was_not_done = await service.complete_task(session, user_id, task_id)
    except TaskNotFound:
        return not_found
    if was_not_done:
        return f"Done: {task.title}", "Done"
    return f"Already done: {task.title}", "Already done"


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
    """Reminder: #12 Write report is due at 18:00; `now` in the user's zone."""
    assert task.due_at is not None
    return f"Reminder: #{task.id} {_short(task.title)} is due at {_when(task.due_at, now)}"


def event_start_text(event: ScheduleEvent, now: datetime) -> str:
    """Starting at 09:00: Standup, until 09:30; `now` in the user's zone."""
    end = event.end_time.astimezone(now.tzinfo)
    return f"Starting at {_when(event.start_time, now)}: {_short(event.title)}, until {end:%H:%M}"


async def morning_plan_text(session: AsyncSession, user_id: int, day: date) -> str:
    """The /today list of `day`, greeted: the morning plan. Of its own day even
    when it comes after midnight (#173)."""
    return "Good morning!\n\n" + (await today_reply(session, user_id, day)).text


def _count(n: int, one: str, many: str) -> str:
    return f"{n} {one if n == 1 else many}"


async def evening_summary_text(
    session: AsyncSession, user_id: int, day: date, now: datetime
) -> str:
    """What was done on `day` and what is left; `now` in the user's zone."""
    summary = await service.day_summary(session, user_id, day, limit=MAX_TASKS)
    # Sent once the next day has begun (an end at 00:00, or a late summary),
    # "today" is that next day, and the summed-up day is not called so (#173).
    after = now.date() > day
    next_day = "today" if after else "tomorrow"
    tomorrow = (
        f"{next_day.capitalize()}: {_count(summary.tomorrow_events, 'event', 'events')}."
        if summary.tomorrow_events
        else f"No events {next_day}."
    )
    # Two lists, each with half of the room the headers leave.
    room = (MAX_REPLY - 200) // 2
    done, _ = _fit(
        [f"#{t.id} {_short(t.title)}" for t in summary.done], room, total=summary.done_total
    )
    left, _ = _fit([task_line(t, now) for t in summary.open], room, total=summary.open_total)
    return "\n".join(
        [
            f"Evening summary, {_weekday(day)}",
            "",
            f"Done ({summary.done_total})",
            *(done or ["Nothing marked done."]),
            "",
            f"Still open ({summary.open_total})",
            *(left or ["Nothing left from the day." if after else "Nothing left for today."]),
            "",
            tomorrow,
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


def _chat_of(update: Update) -> tuple[int, str] | None:
    """The id and type of the chat an update came from (message or button)."""
    if update.message is not None:
        return update.message.chat.id, update.message.chat.type
    callback = update.callback_query
    if callback is not None and callback.message is not None:
        return callback.message.chat.id, callback.message.chat.type
    return None


# --- dispatcher --------------------------------------------------------------


def create_dispatcher(sessions: async_sessionmaker[AsyncSession]) -> Dispatcher:
    """A dispatcher with the bot's handlers; `sessions` opens a database
    session per update."""
    router = Router(name="telegram")
    private = F.chat.type == ChatType.PRIVATE

    async def answer(
        message: Message, build: Callable[[AsyncSession, int], Awaitable[Reply]]
    ) -> None:
        """Answer with what `build` replies for the sender's linked user, then
        commit (a write, or user settings created on first read)."""
        if message.from_user is None:  # a channel post; not in a private chat, but typed so
            return
        async with sessions() as session:
            user_id = await service.linked_user_id(session, message.from_user.id)
            if user_id is None:
                reply = Reply(NOT_LINKED)
            else:
                reply = await build(session, user_id)
                await session.commit()
        await message.answer(reply.text, reply_markup=reply.markup)

    @router.message(CommandStart(), private)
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
        await message.answer(reply)

    @router.message(Command("help"), private)
    async def on_help(message: Message) -> None:
        await answer(message, help_reply)

    @router.message(Command("today"), private)
    async def on_today(message: Message) -> None:
        await answer(message, today_reply)

    @router.message(Command("tasks"), private)
    async def on_tasks(message: Message) -> None:
        await answer(message, tasks_reply)

    @router.message(Command("schedule"), private)
    async def on_schedule(message: Message) -> None:
        await answer(message, schedule_reply)

    @router.message(Command("add"), private)
    async def on_add(message: Message, command: CommandObject) -> None:
        await answer(message, lambda session, user_id: add_reply(session, user_id, command.args))

    @router.message(Command("done"), private)
    async def on_done(message: Message, command: CommandObject) -> None:
        await answer(message, lambda session, user_id: done_reply(session, user_id, command.args))

    @router.message(private)  # last: anything the handlers above did not take
    async def on_other(message: Message) -> None:
        await answer(message, unknown_reply)

    @router.callback_query(F.message.chat.type == ChatType.PRIVATE)
    async def on_button(callback: CallbackQuery, bot: Bot) -> None:
        match = _DONE_DATA.fullmatch(callback.data or "")
        if match is None or callback.message is None:
            await callback.answer()
            return
        async with sessions() as session:
            user_id = await service.linked_user_id(session, callback.from_user.id)
            if user_id is None:
                text, short = NOT_LINKED, None
            else:
                text, short = await complete(session, user_id, int(match[1]))
                await session.commit()
        # The change is committed: a refused answer (the query is too old) must
        # not turn the result below into "Something went wrong".
        with suppress(TelegramAPIError):
            await callback.answer(short)
        # A new message, not an edit of the list: the list stays as it was.
        await bot.send_message(callback.message.chat.id, text)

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
