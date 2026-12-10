"""Telegram bot commands (#31): the service data behind /today, /tasks,
/schedule, /add and /done, and the bot's handlers and replies (with #159)."""

import asyncio
import re
from datetime import UTC, date, datetime, time, timedelta
from zoneinfo import ZoneInfo

import pytest
from aiogram import Bot
from aiogram.exceptions import TelegramBadRequest, TelegramNetworkError
from aiogram.methods import (
    AnswerCallbackQuery,
    SendMessage,
    SetMyCommands,
    SetMyDescription,
    SetMyShortDescription,
)
from aiogram.types import BotCommandScopeAllPrivateChats, InlineKeyboardMarkup, Update
from sqlalchemy import text
from sqlalchemy.ext.asyncio import async_sessionmaker

from app.modules.schedule import service as schedule_service
from app.modules.tasks import service as task_service
from app.modules.tasks.models import TaskStatus
from app.modules.tasks.schemas import TaskListQuery
from app.modules.telegram import bot, service
from app.modules.telegram.add_command import USAGE, NewTask
from tests.telegram_fake import FakeTelegram, callback_update, feed, message_update

KYIV = ZoneInfo("Europe/Kyiv")
TELEGRAM_ID = 4242


@pytest.fixture
def sessions(db_engine):
    return async_sessionmaker(db_engine, expire_on_commit=False)


@pytest.fixture
async def kyiv_user(client, user):
    r = await client.patch(
        "/api/v1/users/me/settings", json={"timezone": "Europe/Kyiv"}, headers=user["headers"]
    )
    assert r.status_code == 200, r.text
    return user


def _local(day: date, at: time) -> datetime:
    return datetime.combine(day, at, tzinfo=KYIV)


def _kyiv_today() -> date:
    return datetime.now(KYIV).date()


async def _task(sessions, user_id: int, title: str, **fields):
    async with sessions() as s:
        task = await task_service.create_task(s, user_id, title=title, **fields)
        await s.commit()
        return task.id


async def _event(sessions, user_id: int, title: str, start: datetime, end: datetime):
    async with sessions() as s:
        event = await schedule_service.create_event(
            s, user_id, title=title, start_time=start, end_time=end
        )
        await s.commit()
        return event.id


async def test_linked_user_id(sessions, user):
    async with sessions() as s:
        assert await service.linked_user_id(s, TELEGRAM_ID) is None

    async with sessions() as s:
        token, _ = await service.create_link_token(s, user["id"])
        await service.link_account(
            s, token, telegram_user_id=TELEGRAM_ID, chat_id=TELEGRAM_ID, username=None
        )
        await s.commit()

    async with sessions() as s:
        assert await service.linked_user_id(s, TELEGRAM_ID) == user["id"]
        assert await service.linked_user_id(s, TELEGRAM_ID + 1) is None


async def test_user_now_is_in_the_user_zone(sessions, kyiv_user):
    async with sessions() as s:
        now = await service.user_now(s, kyiv_user["id"])

    assert now.tzinfo is not None
    assert now.utcoffset() == datetime.now(KYIV).utcoffset()
    assert abs(now - datetime.now(UTC)) < timedelta(minutes=1)


async def test_today_uses_user_timezone(sessions, kyiv_user):
    uid = kyiv_user["id"]
    day = _kyiv_today()
    early = await _task(sessions, uid, "early", due_at=_local(day, time(0, 30)))
    late = await _task(sessions, uid, "late", due_at=_local(day, time(23, 30)))
    await _task(sessions, uid, "tomorrow", due_at=_local(day + timedelta(days=1), time(0, 30)))
    overdue = await _task(sessions, uid, "overdue", due_at=_local(day - timedelta(days=1), time(9)))
    done = await _task(sessions, uid, "done", due_at=_local(day, time(10)))
    archived = await _task(sessions, uid, "archived", due_at=_local(day, time(11)))
    await _task(sessions, uid, "no due")
    in_progress = await _task(sessions, uid, "in progress", due_at=_local(day, time(12)))
    async with sessions() as s:
        await task_service.set_status(s, uid, done, TaskStatus.DONE)
        await task_service.set_status(s, uid, archived, TaskStatus.ARCHIVED)
        await task_service.set_status(s, uid, in_progress, TaskStatus.IN_PROGRESS)
        await s.commit()

    async with sessions() as s:
        result = await service.today(s, uid)

    assert result.day == day
    assert [t.id for t in result.tasks] == [early, in_progress, late, overdue]
    assert result.total_tasks == 4


async def test_today_lists_due_today_before_overdue_oldest_first(sessions, kyiv_user):
    uid = kyiv_user["id"]
    day = _kyiv_today()
    old = await _task(sessions, uid, "old", due_at=_local(day - timedelta(days=5), time(9)))
    newer = await _task(sessions, uid, "newer", due_at=_local(day - timedelta(days=1), time(9)))
    due_late = await _task(sessions, uid, "late", due_at=_local(day, time(20)))
    due_early = await _task(sessions, uid, "early", due_at=_local(day, time(8)))

    async with sessions() as s:
        result = await service.today(s, uid)

    assert [t.id for t in result.tasks] == [due_early, due_late, old, newer]
    assert result.total_tasks == 4


async def test_today_loads_a_bounded_page_and_counts_the_rest(sessions, kyiv_user):
    uid = kyiv_user["id"]
    day = _kyiv_today()
    for n in range(7):
        due_at = _local(day - timedelta(days=9 - n), time(9))
        await _task(sessions, uid, f"overdue {n}", due_at=due_at)
    due = [
        await _task(sessions, uid, f"due {n}", due_at=_local(day, time(10 + n))) for n in range(2)
    ]

    async with sessions() as s:
        result = await service.today(s, uid, limit=5)
        only_today = await service.today(s, uid, limit=2)

    assert len(result.tasks) == 5 and [t.id for t in result.tasks[:2]] == due
    assert result.total_tasks == 9
    assert [t.id for t in only_today.tasks] == due and only_today.total_tasks == 9


async def test_today_events(sessions, kyiv_user):
    uid = kyiv_user["id"]
    day = _kyiv_today()
    today_id = await _event(sessions, uid, "today", _local(day, time(9)), _local(day, time(10)))
    tomorrow = day + timedelta(days=1)
    await _event(sessions, uid, "tomorrow", _local(tomorrow, time(9)), _local(tomorrow, time(10)))

    async with sessions() as s:
        result = await service.today(s, uid)

    assert [e.id for e in result.events] == [today_id]


async def test_open_tasks_by_priority_and_total(sessions, kyiv_user, other_user):
    uid = kyiv_user["id"]
    await _task(sessions, uid, "p3", priority=3)
    first = await _task(sessions, uid, "p1", priority=1)
    second = await _task(sessions, uid, "p2", priority=2)
    done = await _task(sessions, uid, "done p1", priority=1)
    await _task(sessions, other_user["id"], "foreign p1", priority=1)
    async with sessions() as s:
        await task_service.set_status(s, uid, done, TaskStatus.DONE)
        await s.commit()

    async with sessions() as s:
        tasks, total = await service.open_tasks(s, uid, limit=2)

    assert [t.id for t in tasks] == [first, second]
    assert total == 3


async def test_upcoming_events_seven_days(sessions, kyiv_user):
    uid = kyiv_user["id"]
    day = _kyiv_today()
    now = datetime.now(KYIV)
    # Started before now and still going: included. Ended already: not.
    running = await _event(
        sessions, uid, "running", now - timedelta(minutes=30), now + timedelta(minutes=30)
    )
    await _event(sessions, uid, "ended", now - timedelta(hours=3), now - timedelta(hours=2))
    day_6 = day + timedelta(days=6)
    last = await _event(
        sessions, uid, "day 6", _local(day_6, time(23)), _local(day_6, time(23, 30))
    )
    day_7 = day + timedelta(days=7)
    await _event(sessions, uid, "day 7", _local(day_7, time(0, 30)), _local(day_7, time(1)))

    async with sessions() as s:
        events = await service.upcoming_events(s, uid)

    assert [e.id for e in events] == [running, last]

    async with sessions() as s:
        assert [e.id for e in await service.upcoming_events(s, uid, days=1)] == [running]


async def test_add_task_stores_due_in_utc(sessions, kyiv_user):
    uid = kyiv_user["id"]
    day = _kyiv_today() + timedelta(days=30)
    due = _local(day, time(18))

    async with sessions() as s:
        task = await service.add_task(s, uid, NewTask(title="Write report", priority=1, due_at=due))
        await s.commit()
        task_id = task.id

    async with sessions() as s:
        stored = await task_service.get_task(s, uid, task_id)
        assert stored.title == "Write report"
        assert stored.priority == 1
        assert stored.status == TaskStatus.TODO
        assert stored.due_at == due
        assert stored.due_at.utcoffset() == timedelta(0)

    async with sessions() as s:
        no_due = await service.add_task(s, uid, NewTask(title="Someday", priority=3, due_at=None))
        assert no_due.due_at is None


async def test_complete_task(sessions, kyiv_user, other_user):
    uid = kyiv_user["id"]
    task_id = await _task(sessions, uid, "finish me")
    foreign = await _task(sessions, other_user["id"], "not yours")

    async with sessions() as s:
        task, was_not_done = await service.complete_task(s, uid, task_id)
        await s.commit()
        assert (task.id, task.status, was_not_done) == (task_id, TaskStatus.DONE, True)

    async with sessions() as s:
        task, was_not_done = await service.complete_task(s, uid, task_id)
        await s.commit()
        assert (task.id, task.status, was_not_done) == (task_id, TaskStatus.DONE, False)

    async with sessions() as s:
        with pytest.raises(task_service.TaskNotFound):
            await service.complete_task(s, uid, foreign)


async def test_complete_archived_task_counts_as_not_done(sessions, kyiv_user):
    uid = kyiv_user["id"]
    task_id = await _task(sessions, uid, "old")
    async with sessions() as s:
        await task_service.set_status(s, uid, task_id, TaskStatus.ARCHIVED)
        await s.commit()

    async with sessions() as s:
        task, was_not_done = await service.complete_task(s, uid, task_id)

    assert (task.status, was_not_done) == (TaskStatus.DONE, True)


async def test_complete_task_not_found(sessions, kyiv_user):
    async with sessions() as s:
        with pytest.raises(task_service.TaskNotFound):
            await service.complete_task(s, kyiv_user["id"], 999_999_999)


async def _waiting_for_lock(db_engine) -> bool:
    async with db_engine.connect() as conn:
        return bool(await conn.scalar(text("SELECT count(*) FROM pg_locks WHERE NOT granted")))


async def test_complete_task_reads_status_under_the_board_lock(sessions, db_engine, kyiv_user):
    """Another transaction holds the board lock and marks the task done while
    complete_task waits: the status it reports and records must be the one
    after that change, not the one read before waiting."""
    uid = kyiv_user["id"]
    task_id = await _task(sessions, uid, "double tap")

    async with sessions() as other, sessions() as mine:
        await task_service.lock_board(other, uid)
        completing = asyncio.create_task(service.complete_task(mine, uid, task_id))
        for _ in range(100):  # until complete_task is waiting on the lock
            if await _waiting_for_lock(db_engine):
                break
            await asyncio.sleep(0.05)
        else:
            pytest.fail("complete_task did not wait for the board lock")
        await task_service.set_status(other, uid, task_id, TaskStatus.DONE)
        await other.commit()
        task, was_not_done = await completing
        await mine.commit()

    assert (task.status, was_not_done) == (TaskStatus.DONE, False)
    async with db_engine.connect() as conn:
        rows = (
            await conn.execute(
                text(
                    "SELECT old_status, new_status FROM task_status_history "
                    "WHERE task_id = :id ORDER BY id"
                ),
                {"id": task_id},
            )
        ).all()
    assert [(r.old_status, r.new_status) for r in rows] == [(None, "todo"), ("todo", "done")]


# --- bot -------------------------------------------------------------------


def _day_month(day: date) -> str:
    return f"{day.day} {day:%b}"


def _weekday(day: date) -> str:
    return f"{day:%a} {day.day} {day:%b}"


async def _link(sessions, user_id: int, telegram_user_id: int = TELEGRAM_ID) -> None:
    async with sessions() as s:
        token, _ = await service.create_link_token(s, user_id)
        await service.link_account(
            s, token, telegram_user_id=telegram_user_id, chat_id=telegram_user_id, username=None
        )
        await s.commit()


@pytest.fixture
async def linked(sessions, kyiv_user):
    await _link(sessions, kyiv_user["id"])
    return kyiv_user


def _says(text: str, chat_type: str = "private") -> Update:
    return message_update(text, user_id=TELEGRAM_ID, chat_type=chat_type)


def _press(data: str, chat_type: str = "private") -> Update:
    return callback_update(data, user_id=TELEGRAM_ID, chat_type=chat_type)


def _texts(telegram: FakeTelegram) -> list[str | None]:
    assert all(m.chat_id == TELEGRAM_ID for m in telegram.sent())
    return [m.text for m in telegram.sent()]


def _buttons(message: SendMessage) -> list[list[tuple[str, str | None]]]:
    markup = message.reply_markup
    assert isinstance(markup, InlineKeyboardMarkup)
    return [[(b.text, b.callback_data) for b in row] for row in markup.inline_keyboard]


async def _task_count(db_engine) -> int:
    async with db_engine.connect() as conn:
        return int(await conn.scalar(text("SELECT count(*) FROM tasks")) or 0)


async def _status(sessions, user_id: int, task_id: int) -> TaskStatus:
    async with sessions() as s:
        return (await task_service.get_task(s, user_id, task_id)).status


@pytest.mark.parametrize("command", ["/today", "/tasks", "/add Buy milk", "/done 1", "/schedule"])
async def test_commands_need_a_linked_account(sessions, db_engine, user, command):
    telegram = await feed(sessions, _says(command))

    assert _texts(telegram) == [bot.NOT_LINKED]
    assert await _task_count(db_engine) == 0


async def test_today_reply_and_buttons(sessions, linked):
    uid = linked["id"]
    day = _kyiv_today()
    yesterday = day - timedelta(days=1)
    overdue = await _task(sessions, uid, "Pay rent", priority=2, due_at=_local(yesterday, time(9)))
    due = await _task(sessions, uid, "Call Ann", priority=1, due_at=_local(day, time(18)))
    await _task(sessions, uid, "Later", due_at=_local(day + timedelta(days=1), time(9)))
    await _task(sessions, uid, "Someday")
    await _event(sessions, uid, "Standup", _local(day, time(9)), _local(day, time(9, 30)))

    telegram = await feed(sessions, _says("/today"))

    assert _texts(telegram) == [
        f"Today, {_weekday(day)}\n\n"
        "Tasks\n"
        f"#{due} P1 Call Ann · due 18:00\n"
        f"#{overdue} P2 Pay rent · overdue since {_day_month(yesterday)}\n\n"
        "Events\n"
        "09:00–09:30 Standup"
    ]
    assert _buttons(telegram.sent()[0]) == [
        [(f"✓ #{due}", f"done:{due}"), (f"✓ #{overdue}", f"done:{overdue}")]
    ]


async def test_today_shows_tasks_due_today_among_many_overdue(sessions, linked):
    uid = linked["id"]
    day = _kyiv_today()
    async with sessions() as s:
        for n in range(25):
            await task_service.create_task(
                s, uid, title=f"old {n:02}", due_at=_local(day - timedelta(days=30 - n), time(9))
            )
        await s.commit()
    due = await _task(sessions, uid, "Due today", due_at=_local(day, time(18)))

    telegram = await feed(sessions, _says("/today"))

    [reply] = _texts(telegram)
    assert reply is not None
    task_lines = reply.split("\n\nEvents\n")[0].split("\n")[3:]
    assert task_lines[0] == f"#{due} P3 Due today · due 18:00"
    assert len(task_lines) == 21  # 20 tasks and the "more" line
    assert _hidden(task_lines[-1]) == 6
    buttons = [b for row in _buttons(telegram.sent()[0]) for b in row]
    assert len(buttons) == 20 and buttons[0] == (f"✓ #{due}", f"done:{due}")


async def test_today_empty(sessions, linked):
    telegram = await feed(sessions, _says("/today"))

    assert _texts(telegram) == [
        f"Today, {_weekday(_kyiv_today())}\n\nTasks\nNothing due today.\n\nEvents\nNo events today."
    ]
    assert telegram.sent()[0].reply_markup is None


async def test_tasks_reply_lists_more(sessions, linked):
    uid = linked["id"]
    later = _kyiv_today() + timedelta(days=30)
    long_id = await _task(sessions, uid, "x" * 150, priority=1, due_at=_local(later, time(10)))
    ids = [await _task(sessions, uid, f"Task {n}") for n in range(21)]

    telegram = await feed(sessions, _says("/tasks"))

    lines = [f"#{long_id} P1 {'x' * 99}… · due {_day_month(later)}"]
    lines += [f"#{ids[n]} P3 Task {n}" for n in range(19)]
    assert _texts(telegram) == ["\n".join([*lines, "…and 2 more in TaskFlow."])]
    listed = [long_id, *ids[:19]]
    assert _buttons(telegram.sent()[0]) == [
        [(f"✓ #{i}", f"done:{i}") for i in listed[row : row + 4]] for row in range(0, 20, 4)
    ]


async def test_tasks_none_open(sessions, linked):
    telegram = await feed(sessions, _says("/tasks"))

    assert _texts(telegram) == ["No open tasks."]
    assert telegram.sent()[0].reply_markup is None


async def test_schedule_reply_groups_by_day(sessions, linked):
    uid = linked["id"]
    day_1 = _kyiv_today() + timedelta(days=1)
    day_3 = _kyiv_today() + timedelta(days=3)
    night = _local(day_3, time(23))
    await _event(sessions, uid, "Review", _local(day_1, time(14)), _local(day_1, time(15)))
    await _event(sessions, uid, "Standup", _local(day_1, time(9)), _local(day_1, time(10)))
    await _event(sessions, uid, "Night shift", night, night + timedelta(hours=2))

    telegram = await feed(sessions, _says("/schedule"))

    assert _texts(telegram) == [
        f"{_weekday(day_1)}\n"
        "09:00–10:00 Standup\n"
        "14:00–15:00 Review\n\n"
        f"{_weekday(day_3)}\n"
        "23:00–01:00 Night shift"
    ]


async def test_schedule_empty(sessions, linked):
    telegram = await feed(sessions, _says("/schedule"))

    assert _texts(telegram) == ["No events in the next 7 days."]


TELEGRAM_LIMIT = 4096  # UTF-16 code units in one message


def _tg_len(text: str) -> int:
    """Telegram counts UTF-16 code units: an emoji outside the BMP is two."""
    return len(text.encode("utf-16-le")) // 2


_EVENT_LINE = re.compile(r"\d\d:\d\d–\d\d:\d\d ")


def _hidden(line: str) -> int:
    match = re.fullmatch(r"…and (\d+) more in TaskFlow\.", line)
    assert match, line
    return int(match[1])


async def test_schedule_reply_fits_telegram_limit(sessions, linked):
    uid = linked["id"]
    async with sessions() as s:
        for n in range(60):
            day = _kyiv_today() + timedelta(days=1 + n // 10)
            begins = _local(day, time(8)) + timedelta(minutes=30 * (n % 10))
            await schedule_service.create_event(
                s,
                uid,
                title=f"{n:02} " + "e" * 150,
                start_time=begins,
                end_time=begins + timedelta(minutes=20),
            )
        await s.commit()

    telegram = await feed(sessions, _says("/schedule"))

    [reply] = _texts(telegram)
    assert reply is not None and _tg_len(reply) <= TELEGRAM_LIMIT
    lines = reply.split("\n")
    shown = sum(1 for line in lines if _EVENT_LINE.match(line))
    assert shown + _hidden(lines[-1]) == 60


async def test_schedule_reply_with_emoji_titles_fits_telegram_limit(sessions, linked):
    uid = linked["id"]
    async with sessions() as s:
        for n in range(60):
            day = _kyiv_today() + timedelta(days=1 + n // 10)
            begins = _local(day, time(8)) + timedelta(minutes=30 * (n % 10))
            await schedule_service.create_event(
                s,
                uid,
                title="🎉" * 100,
                start_time=begins,
                end_time=begins + timedelta(minutes=20),
            )
        await s.commit()

    telegram = await feed(sessions, _says("/schedule"))

    [reply] = _texts(telegram)
    assert reply is not None and _tg_len(reply) <= TELEGRAM_LIMIT
    lines = reply.split("\n")
    shown = sum(1 for line in lines if _EVENT_LINE.match(line))
    assert shown + _hidden(lines[-1]) == 60


async def test_tasks_reply_with_emoji_titles_fits_telegram_limit(sessions, linked):
    uid = linked["id"]
    async with sessions() as s:
        for _ in range(20):
            await task_service.create_task(s, uid, title="🎉" * 100)
        await s.commit()

    telegram = await feed(sessions, _says("/tasks"))

    [reply] = _texts(telegram)
    assert reply is not None and _tg_len(reply) <= TELEGRAM_LIMIT
    lines = reply.split("\n")
    assert len(lines) - 1 + _hidden(lines[-1]) == 20


async def test_today_reply_fits_telegram_limit(sessions, linked):
    uid = linked["id"]
    day = _kyiv_today()
    async with sessions() as s:
        for n in range(25):
            await task_service.create_task(
                s, uid, title=f"{n:02} " + "t" * 150, due_at=_local(day, time(23, 30))
            )
        for n in range(35):
            begins = _local(day, time(0)) + timedelta(minutes=15 * n)
            await schedule_service.create_event(
                s,
                uid,
                title=f"{n:02} " + "e" * 150,
                start_time=begins,
                end_time=begins + timedelta(minutes=10),
            )
        await s.commit()

    telegram = await feed(sessions, _says("/today"))

    [reply] = _texts(telegram)
    assert reply is not None and _tg_len(reply) <= TELEGRAM_LIMIT
    tasks, events = reply.split("\n\nEvents\n")
    task_lines = tasks.split("\n")[3:]
    event_lines = events.split("\n")
    assert len(task_lines) - 1 + _hidden(task_lines[-1]) == 25
    assert len(event_lines) - 1 + _hidden(event_lines[-1]) == 35
    buttons = [b for row in _buttons(telegram.sent()[0]) for b in row]
    # Buttons for the listed tasks only.
    assert [text for text, _ in buttons] == [f"✓ {line.split(' ')[0]}" for line in task_lines[:-1]]


async def test_titles_with_newlines_stay_on_one_line(sessions, linked):
    uid = linked["id"]
    day = _kyiv_today() + timedelta(days=1)
    task_id = await _task(sessions, uid, "Buy\nmilk  and\tbread")
    await _event(sessions, uid, "Stand\n\nup", _local(day, time(9)), _local(day, time(10)))

    tasks = await feed(sessions, _says("/tasks"))
    schedule = await feed(sessions, _says("/schedule"))

    assert _texts(tasks) == [f"#{task_id} P3 Buy milk and bread"]
    assert _texts(schedule) == [f"{_weekday(day)}\n09:00–10:00 Stand up"]


async def test_add_creates_task_and_answers(sessions, linked):
    uid = linked["id"]
    tomorrow = _kyiv_today() + timedelta(days=1)

    telegram = await feed(sessions, _says("/add Write report !1 tomorrow 18:00"))
    plain = await feed(sessions, _says("/add Someday"))

    async with sessions() as s:
        tasks, _ = await task_service.list_user_tasks(s, uid, TaskListQuery())
    [report, someday] = sorted(tasks, key=lambda t: t.id)
    assert (report.title, report.priority, report.due_at) == (
        "Write report",
        1,
        _local(tomorrow, time(18)),
    )
    assert (someday.title, someday.priority, someday.due_at) == ("Someday", 3, None)
    assert _texts(telegram) == [
        f"Added #{report.id}: Write report · P1 · due {_weekday(tomorrow)} 18:00"
    ]
    assert _texts(plain) == [f"Added #{someday.id}: Someday · P3"]


async def test_add_error_answers_and_creates_nothing(sessions, db_engine, linked):
    bad_date = await feed(sessions, _says("/add Call Ann 31.02"))
    empty = await feed(sessions, _says("/add"))

    assert _texts(bad_date) == [f'Can\'t read the date or time "31.02". {USAGE}']
    assert _texts(empty) == [USAGE]
    assert await _task_count(db_engine) == 0


async def test_add_with_a_full_task_list_explains_and_creates_nothing(
    sessions, db_engine, linked, monkeypatch
):
    async def no_room(session, user_id):
        raise task_service.NoRoomAtEnd("no room at the end of the list; pass position explicitly")

    monkeypatch.setattr(task_service, "next_position", no_room)

    telegram = await feed(sessions, _says("/add Buy milk"))

    assert _texts(telegram) == [
        "Can't add the task: your task list has no room at the end. "
        "Move or delete some tasks in TaskFlow and try again."
    ]
    assert await _task_count(db_engine) == 0


async def test_done_command(sessions, linked):
    uid = linked["id"]
    task_id = await _task(sessions, uid, "Finish me")

    done = await feed(sessions, _says(f"/done {task_id}"))
    again = await feed(sessions, _says(f"/done #{task_id}"))

    assert _texts(done) == ["Done: Finish me"]
    assert _texts(again) == ["Already done: Finish me"]
    assert await _status(sessions, uid, task_id) == TaskStatus.DONE
    for bad in ["/done", "/done abc", "/done 0", "/done -3", "/done 4 5", "/done ４２"]:
        assert _texts(await feed(sessions, _says(bad))) == [bot.DONE_USAGE], bad
    # Beyond the id column's range: not found rather than a database error.
    assert _texts(await feed(sessions, _says("/done 99999999999"))) == [
        "Task #99999999999 not found."
    ]


async def test_done_other_users_task_not_found(sessions, linked, other_user):
    foreign = await _task(sessions, other_user["id"], "Not yours")

    telegram = await feed(sessions, _says(f"/done {foreign}"))

    assert _texts(telegram) == [f"Task #{foreign} not found."]
    assert await _status(sessions, other_user["id"], foreign) == TaskStatus.TODO


async def test_done_button_marks_done_and_answers_callback(sessions, linked):
    uid = linked["id"]
    task_id = await _task(sessions, uid, "Press me")

    first = await feed(sessions, _press(f"done:{task_id}"))
    second = await feed(sessions, _press(f"done:{task_id}"))
    missing = await feed(sessions, _press("done:999999999"))

    assert [(a.callback_query_id, a.text) for a in first.answered()] == [("cb-1", "Done")]
    assert _texts(first) == ["Done: Press me"]
    assert [a.text for a in second.answered()] == ["Already done"]
    assert _texts(second) == ["Already done: Press me"]
    assert [a.text for a in missing.answered()] == ["Not found"]
    assert _texts(missing) == ["Task #999999999 not found."]
    assert await _status(sessions, uid, task_id) == TaskStatus.DONE


@pytest.mark.parametrize("data", ["done:abc", "done:0", "done:", "done:-1", "other:1"])
async def test_done_button_with_bad_data_is_ignored(sessions, linked, data):
    telegram = await feed(sessions, _press(data))

    assert [a.text for a in telegram.answered()] == [None]
    assert telegram.sent() == []


async def test_done_button_for_deleted_task_not_found(sessions, db_engine, linked):
    uid = linked["id"]
    task_id = await _task(sessions, uid, "Gone")
    async with sessions() as s:
        await task_service.delete_task(s, uid, task_id)
        await s.commit()

    telegram = await feed(sessions, _press(f"done:{task_id}"))

    assert [a.text for a in telegram.answered()] == ["Not found"]
    assert _texts(telegram) == [f"Task #{task_id} not found."]
    assert await _task_count(db_engine) == 0
    async with db_engine.connect() as conn:
        history = await conn.scalar(
            text("SELECT count(*) FROM task_status_history WHERE task_id = :id"), {"id": task_id}
        )
    assert history == 0


class _CallbackExpired(FakeTelegram):
    """Telegram refuses the callback answer (the query is too old)."""

    async def make_request(self, bot, method, timeout=None):  # type: ignore[no-untyped-def]
        if isinstance(method, AnswerCallbackQuery):
            self.calls.append(method)
            raise TelegramBadRequest(method=method, message="query is too old")
        return await super().make_request(bot, method, timeout)


async def test_done_button_result_sent_when_callback_answer_fails(sessions, linked):
    uid = linked["id"]
    task_id = await _task(sessions, uid, "Press me")

    telegram = await feed(sessions, _press(f"done:{task_id}"), telegram=_CallbackExpired())

    assert _texts(telegram) == ["Done: Press me"]
    assert await _status(sessions, uid, task_id) == TaskStatus.DONE


async def test_done_button_after_unlink_says_not_linked(sessions, linked):
    uid = linked["id"]
    task_id = await _task(sessions, uid, "Press me")
    async with sessions() as s:
        await service.unlink(s, uid)
        await s.commit()

    telegram = await feed(sessions, _press(f"done:{task_id}"))

    assert len(telegram.answered()) == 1
    assert _texts(telegram) == [bot.NOT_LINKED]
    assert await _status(sessions, uid, task_id) == TaskStatus.TODO


async def test_done_button_after_move_to_other_user_not_found(sessions, linked, other_user):
    uid = linked["id"]
    task_id = await _task(sessions, uid, "Press me")
    await _link(sessions, other_user["id"])  # this Telegram now belongs to other_user

    telegram = await feed(sessions, _press(f"done:{task_id}"))

    assert _texts(telegram) == [f"Task #{task_id} not found."]
    assert await _status(sessions, uid, task_id) == TaskStatus.TODO


async def test_help_and_start_without_token_when_linked(sessions, user):
    assert _texts(await feed(sessions, _says("/start"))) == [bot.NO_TOKEN]
    assert _texts(await feed(sessions, _says("/help"))) == [bot.NOT_LINKED]

    await _link(sessions, user["id"])

    assert _texts(await feed(sessions, _says("/help"))) == [bot.HELP]
    assert _texts(await feed(sessions, _says("/start"))) == [bot.HELP]
    for command in ["/today", "/tasks", "/add", "/done", "/schedule", "/help"]:
        assert command in bot.HELP
    assert "/add Write report !1 tomorrow 18:00" in bot.HELP
    assert [c.command for c in bot.COMMANDS] == [
        "today",
        "tasks",
        "add",
        "done",
        "schedule",
        "help",
    ]


async def test_unknown_text(sessions, user):
    assert _texts(await feed(sessions, _says("hello"))) == [bot.NOT_LINKED]

    await _link(sessions, user["id"])

    assert _texts(await feed(sessions, _says("hello"))) == [bot.UNKNOWN]
    assert _texts(await feed(sessions, _says("/nope"))) == [bot.UNKNOWN]


async def test_failure_answers_something_went_wrong(sessions, linked, monkeypatch, caplog):
    async def broken(*args, **kwargs):
        raise RuntimeError("database is gone")

    monkeypatch.setattr(service, "open_tasks", broken)
    monkeypatch.setattr(service, "complete_task", broken)

    # The error handler marks the update handled: feed_update does not raise.
    command = await feed(sessions, _says("/tasks"))
    button = await feed(sessions, _press("done:1"))

    assert _texts(command) == [bot.SOMETHING_WRONG]
    assert _texts(button) == [bot.SOMETHING_WRONG]
    assert [a.text for a in button.answered()] == [None]
    failures = [r for r in caplog.records if r.exc_info and r.exc_info[0] is RuntimeError]
    assert len(failures) == 2


class _TelegramDown(FakeTelegram):
    """Telegram unreachable for sending messages and setting commands."""

    async def make_request(self, bot, method, timeout=None):  # type: ignore[no-untyped-def]
        if isinstance(method, SendMessage | SetMyCommands):
            self.calls.append(method)
            raise TelegramNetworkError(method=method, message="unreachable")
        return await super().make_request(bot, method, timeout)


async def test_failure_to_apologise_is_logged_and_swallowed(sessions, linked, caplog):
    telegram = await feed(sessions, _says("/tasks"), telegram=_TelegramDown())

    # The /tasks reply failed, then the apology failed too: both are logged.
    assert _texts(telegram) == ["No open tasks.", bot.SOMETHING_WRONG]
    assert sum(1 for r in caplog.records if r.exc_info) == 2


async def test_commands_ignored_outside_private_chat(sessions, db_engine, linked):
    task_id = await _task(sessions, linked["id"], "Group")

    for command in ["/today", "/tasks", "/add Buy milk", f"/done {task_id}", "/help", "hi"]:
        telegram = await feed(sessions, _says(command, chat_type="group"))
        assert telegram.calls == [], command
    button = await feed(sessions, _press(f"done:{task_id}", chat_type="group"))

    assert button.calls == []
    assert await _task_count(db_engine) == 1
    assert await _status(sessions, linked["id"], task_id) == TaskStatus.TODO


async def test_publish_commands():
    telegram = FakeTelegram()

    await bot.publish_commands(Bot(token="42:test-token", session=telegram))

    [call] = telegram.calls
    assert isinstance(call, SetMyCommands) and call.commands == bot.COMMANDS
    # Only private chats: the bot ignores the commands in groups.
    assert isinstance(call.scope, BotCommandScopeAllPrivateChats)


async def test_publish_commands_failure_does_not_stop_the_bot(caplog):
    telegram = _TelegramDown()

    await bot.publish_commands(Bot(token="42:test-token", session=telegram))

    assert len(telegram.calls) == 1
    assert any(r.exc_info for r in caplog.records)


async def test_publish_description():
    """The texts Telegram shows before Start and in the bot's profile come
    from the code, so the real bot and a test one say the same."""
    telegram = FakeTelegram()

    await bot.publish_description(Bot(token="42:test-token", session=telegram))

    [long, short] = telegram.calls
    assert isinstance(long, SetMyDescription) and long.description == bot.DESCRIPTION
    assert isinstance(short, SetMyShortDescription)
    assert short.short_description == bot.SHORT_DESCRIPTION
    # Telegram's limits.
    assert len(bot.DESCRIPTION) <= 512 and len(bot.SHORT_DESCRIPTION) <= 120
    # Where to start: the bot can only link an account from a Settings link.
    assert "Settings" in bot.DESCRIPTION


class _DescriptionDown(FakeTelegram):
    async def make_request(self, bot, method, timeout=None):  # type: ignore[no-untyped-def]
        if isinstance(method, SetMyDescription):
            self.calls.append(method)
            raise TelegramNetworkError(method=method, message="unreachable")
        return await super().make_request(bot, method, timeout)


async def test_publish_description_failure_does_not_stop_the_bot(caplog):
    telegram = _DescriptionDown()

    await bot.publish_description(Bot(token="42:test-token", session=telegram))

    # The short description is still set, and the failure is logged.
    assert [type(c) for c in telegram.calls] == [SetMyDescription, SetMyShortDescription]
    assert any(r.exc_info for r in caplog.records)
