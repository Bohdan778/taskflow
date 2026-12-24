"""Telegram bot commands (#31): the service data behind /today, /tasks,
/schedule, /add and /done, and the bot's handlers and replies (with #159)."""

import asyncio
import html
import re
from datetime import UTC, date, datetime, time, timedelta
from zoneinfo import ZoneInfo

import pytest
from aiogram import Bot
from aiogram.exceptions import TelegramBadRequest, TelegramNetworkError
from aiogram.methods import (
    AnswerCallbackQuery,
    EditMessageText,
    SendMessage,
    SetChatMenuButton,
    SetMyCommands,
    SetMyDescription,
    SetMyShortDescription,
)
from aiogram.types import (
    BotCommandScopeAllPrivateChats,
    InlineKeyboardMarkup,
    MenuButtonDefault,
    MenuButtonWebApp,
    Update,
)
from sqlalchemy import event, select, text, update
from sqlalchemy.ext.asyncio import async_sessionmaker

from app.core.config import settings
from app.modules.notifications import channels
from app.modules.notifications.models import Notification
from app.modules.projects.models import Project
from app.modules.reminders import service as reminders
from app.modules.schedule import service as schedule_service
from app.modules.tasks import service as task_service
from app.modules.tasks.models import Task, TaskStatus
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
        token, _ = await service.create_link_token(s, user["id"], token_version=0)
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
        result = await service.today(s, uid, await service.user_now(s, uid))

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
        result = await service.today(s, uid, await service.user_now(s, uid))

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
        now = await service.user_now(s, uid)
        result = await service.today(s, uid, now, limit=5)
        only_today = await service.today(s, uid, now, limit=2)

    assert len(result.tasks) == 5 and [t.id for t in result.tasks[:2]] == due
    assert result.total_tasks == 9
    assert [t.id for t in only_today.tasks] == due and only_today.total_tasks == 9


async def test_today_reply_reads_the_settings_once(sessions, db_engine, kyiv_user):
    """Each query is a round trip to the database (#397)."""
    queries: list[str] = []

    def record(conn, cursor, statement, *args):
        queries.append(statement)

    event.listen(db_engine.sync_engine, "before_cursor_execute", record)
    try:
        async with sessions() as s:
            await bot.today_reply(s, kyiv_user["id"])
    finally:
        event.remove(db_engine.sync_engine, "before_cursor_execute", record)

    assert sum("FROM user_settings" in q for q in queries) == 1


async def test_today_events(sessions, kyiv_user):
    uid = kyiv_user["id"]
    day = _kyiv_today()
    today_id = await _event(sessions, uid, "today", _local(day, time(9)), _local(day, time(10)))
    tomorrow = day + timedelta(days=1)
    await _event(sessions, uid, "tomorrow", _local(tomorrow, time(9)), _local(tomorrow, time(10)))

    async with sessions() as s:
        result = await service.today(s, uid, await service.user_now(s, uid))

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
        tasks, total = await service.open_tasks(s, uid, datetime.now(KYIV), limit=2)

    assert [t.id for t in tasks] == [first, second]
    assert total == 3


async def test_open_tasks_by_group_then_priority(sessions, kyiv_user):
    uid = kyiv_user["id"]
    day = _kyiv_today()
    nodate_p1 = await _task(sessions, uid, "no date", priority=1)
    later_p2 = await _task(
        sessions, uid, "later", priority=2, due_at=_local(day + timedelta(days=2), time(9))
    )
    today_p3 = await _task(sessions, uid, "today p3", priority=3, due_at=_local(day, time(18)))
    overdue_p5 = await _task(
        sessions, uid, "overdue", priority=5, due_at=_local(day - timedelta(days=3), time(9))
    )
    today_p1 = await _task(sessions, uid, "today p1", priority=1, due_at=_local(day, time(20)))
    now = datetime.now(KYIV)

    async with sessions() as s:
        tasks, total = await service.open_tasks(s, uid, now, limit=10)
        past_end, past_total = await service.open_tasks(s, uid, now, limit=2, offset=10)

    assert [t.id for t in tasks] == [overdue_p5, today_p1, today_p3, later_p2, nodate_p1]
    assert total == 5
    assert (past_end, past_total) == ([], 5)


async def test_open_tasks_groups_by_the_day_of_now(sessions, kyiv_user):
    """The buckets follow the `now` passed in, at local midnight bounds."""
    uid = kyiv_user["id"]
    day = _kyiv_today() + timedelta(days=10)  # a day the clock is not on
    at_start = await _task(sessions, uid, "at start", priority=3, due_at=_local(day, time(0)))
    at_end = await _task(
        sessions, uid, "at end", priority=1, due_at=_local(day + timedelta(days=1), time(0))
    )
    before = await _task(
        sessions, uid, "before", priority=4, due_at=_local(day, time(0)) - timedelta(minutes=1)
    )
    now = datetime.combine(day, time(12), tzinfo=KYIV)

    async with sessions() as s:
        tasks, _ = await service.open_tasks(s, uid, now)

    # before → Overdue, at start → Today, at end (next midnight) → Later.
    assert [t.id for t in tasks] == [before, at_start, at_end]


@pytest.mark.parametrize(
    "day",
    [date(2027, 3, 28), date(2027, 10, 31)],
    ids=["summer-time-23h", "winter-time-25h"],
)
async def test_open_tasks_groups_on_a_dst_change_day(sessions, kyiv_user, day):
    """#296: on a 23 or 25 hour day the buckets end at the next local
    midnight, not 24 hours after this one, and match the bot's headers."""
    uid = kyiv_user["id"]
    before = await _task(
        sessions, uid, "before", priority=5, due_at=_local(day, time(0)) - timedelta(minutes=1)
    )
    at_start = await _task(sessions, uid, "at start", priority=3, due_at=_local(day, time(0)))
    late = await _task(sessions, uid, "late", priority=4, due_at=_local(day, time(23, 30)))
    at_end = await _task(
        sessions, uid, "at end", priority=1, due_at=_local(day + timedelta(days=1), time(0))
    )
    now = datetime.combine(day, time(12), tzinfo=KYIV)

    async with sessions() as s:
        tasks, _ = await service.open_tasks(s, uid, now)

    assert [t.id for t in tasks] == [before, at_start, late, at_end]
    assert [bot._group_of(t, now) for t in tasks] == [0, 1, 1, 2]


async def test_open_tasks_follows_the_task_list_filters(sessions, kyiv_user, monkeypatch):
    """#295: a filter added to the task list (here: hide one title) reaches /tasks."""
    uid = kyiv_user["id"]
    shown = await _task(sessions, uid, "shown", priority=2)
    await _task(sessions, uid, "hidden", priority=1)
    original = task_service._filtered
    monkeypatch.setattr(
        task_service,
        "_filtered",
        lambda user_id, params: original(user_id, params).where(Task.title != "hidden"),
    )

    async with sessions() as s:
        tasks, total = await service.open_tasks(s, uid, datetime.now(KYIV))
        past_end, past_total = await service.open_tasks(
            s, uid, datetime.now(KYIV), limit=1, offset=5
        )

    assert [t.id for t in tasks] == [shown]
    assert total == 1
    assert (past_end, past_total) == ([], 1)


async def test_list_user_tasks_order_by_replaces_the_sort(sessions, kyiv_user):
    uid = kyiv_user["id"]
    a = await _task(sessions, uid, "b", priority=1)
    b = await _task(sessions, uid, "a", priority=2)
    c = await _task(sessions, uid, "a", priority=1)
    # The update writes a new row version after c's, and since due_at is
    # indexed (no HOT update) the user_id index points there too: b and c
    # (equal titles) are no longer in id order in the heap or in that index,
    # so only the id tie-break gives b, c.
    async with sessions() as s:
        await s.execute(
            update(Task).where(Task.id == b).values(due_at=datetime.now(UTC) + timedelta(days=1))
        )
        await s.commit()

    async with sessions() as s:
        tasks, total = await task_service.list_user_tasks(
            s, uid, TaskListQuery(sort="-priority"), order_by=(Task.title,)
        )

    assert [t.id for t in tasks] == [b, c, a]  # by title, ties by id; -priority ignored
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
        token, _ = await service.create_link_token(s, user_id, token_version=0)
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
    tasks = reply.split("\n\n<b>🗓 Events</b>\n")[0]
    assert f"<b>📅 Today</b>\n<b>Due today</b>  ·  P3\n<i>18:00 · #{due}</i>" in tasks
    assert tasks.count("<i>") == 20  # 19 of the overdue ones, then the "more" line
    assert _hidden(tasks.split("\n")[-1]) == 6
    buttons = [b for row in _buttons(telegram.sent()[0]) for b in row]
    assert len(buttons) == 20 and buttons[-1] == ("✓ Due today", f"done:{due}:d")


async def test_tasks_cuts_long_titles(sessions, linked):
    uid = linked["id"]
    long_id = await _task(sessions, uid, "x" * 150, priority=1)

    telegram = await feed(sessions, _says("/tasks"))

    assert _texts(telegram) == [f"<b>📌 No date</b>\n<b>{'x' * 99}…</b>  ·  P1\n<i>#{long_id}</i>"]
    assert _buttons(telegram.sent()[0]) == [[(f"✓ {'x' * 23}…", f"done:{long_id}:t:0")]]


async def _project(sessions, user_id: int, name: str) -> int:
    async with sessions() as s:
        project = Project(user_id=user_id, name=name)
        s.add(project)
        await s.commit()
        return project.id


async def test_tasks_groups_overdue_today_later_and_no_date(sessions, linked):
    """#200, variant A: groups by due day, the title bold, its details below."""
    uid = linked["id"]
    day = _kyiv_today()
    home = await _project(sessions, uid, "Home")
    two_days_ago, in_three_days = day - timedelta(days=2), day + timedelta(days=3)
    someday = await _task(sessions, uid, "Someday", priority=4)
    flights = await _task(sessions, uid, "Book flights", due_at=_local(in_three_days, time(10)))
    report = await _task(sessions, uid, "Write report", priority=2, due_at=_local(day, time(18)))
    rent = await _task(
        sessions, uid, "Pay rent", priority=1, project_id=home, due_at=_local(two_days_ago, time(9))
    )

    telegram = await feed(sessions, _says("/tasks"))

    [message] = telegram.sent()
    assert message.parse_mode == "HTML"
    assert message.text == "\n".join(
        [
            "<b>🔴 Overdue</b>",
            "<b>Pay rent</b>  ·  P1",
            f"<i>Home · was due {_day_month(two_days_ago)} · #{rent}</i>",
            "",
            "<b>📅 Today</b>",
            "<b>Write report</b>  ·  P2",
            f"<i>18:00 · #{report}</i>",
            "",
            "<b>🗓 Later</b>",
            "<b>Book flights</b>  ·  P3",
            f"<i>{_day_month(in_three_days)} · #{flights}</i>",
            "",
            "<b>📌 No date</b>",
            "<b>Someday</b>  ·  P4",
            f"<i>#{someday}</i>",
        ]
    )


async def test_tasks_escapes_titles_and_projects(sessions, linked):
    uid = linked["id"]
    project = await _project(sessions, uid, "R&D <lab>")
    task = await _task(sessions, uid, "<b>x</b> & y", project_id=project)

    telegram = await feed(sessions, _says("/tasks"))

    assert _texts(telegram) == [
        "<b>📌 No date</b>\n"
        "<b>&lt;b&gt;x&lt;/b&gt; &amp; y</b>  ·  P3\n"
        f"<i>R&amp;D &lt;lab&gt; · #{task}</i>"
    ]


async def test_tasks_buttons_name_the_task(sessions, linked):
    uid = linked["id"]
    report = await _task(sessions, uid, "Write report")
    long = await _task(sessions, uid, "A rather long task title that goes on")

    telegram = await feed(sessions, _says("/tasks"))

    assert _buttons(telegram.sent()[0]) == [
        [
            ("✓ Write report", f"done:{report}:t:0"),
            ("✓ A rather long task titl…", f"done:{long}:t:0"),
        ]
    ]


async def test_tasks_low_priority_overdue_is_on_page_one(sessions, linked):
    """#271: Overdue is complete on page 1, whatever the priority."""
    uid = linked["id"]
    day = _kyiv_today()
    for n in range(8):
        await _task(sessions, uid, f"Task {n}", priority=1)
    late = await _task(
        sessions, uid, "Old bill", priority=5, due_at=_local(day - timedelta(days=4), time(9))
    )

    telegram = await feed(sessions, _says("/tasks"))

    [message] = telegram.sent()
    assert message.text is not None
    assert message.text.startswith("<b>🔴 Overdue</b>\n<b>Old bill</b>  ·  P5")
    assert "Task 7" not in message.text  # pushed to page 2
    assert _buttons(message)[0][0] == ("✓ Old bill", f"done:{late}:t:0")
    assert _buttons(message)[-1] == [("1/2", "noop"), ("›", "tasks:1")]


async def test_tasks_pages_of_eight(sessions, linked):
    uid = linked["id"]
    ids = [await _task(sessions, uid, f"Task {n}") for n in range(10)]

    telegram = await feed(sessions, _says("/tasks"))

    [message] = telegram.sent()
    assert message.text is not None and "Task 7" in message.text and "Task 8" not in message.text
    rows = _buttons(message)
    assert rows[:4] == [
        [(f"✓ Task {n}", f"done:{ids[n]}:t:0") for n in (row, row + 1)] for row in range(0, 8, 2)
    ]
    assert rows[4] == [("1/2", "noop"), ("›", "tasks:1")]


async def test_today_groups_and_events_in_html(sessions, linked):
    uid = linked["id"]
    day = _kyiv_today()
    yesterday = day - timedelta(days=1)
    overdue = await _task(sessions, uid, "Pay rent", priority=2, due_at=_local(yesterday, time(9)))
    due = await _task(sessions, uid, "Call Ann", priority=1, due_at=_local(day, time(18)))
    await _task(sessions, uid, "Later", due_at=_local(day + timedelta(days=1), time(9)))
    await _task(sessions, uid, "Someday")
    await _event(sessions, uid, "Stand & up", _local(day, time(9)), _local(day, time(9, 30)))

    telegram = await feed(sessions, _says("/today"))

    [message] = telegram.sent()
    assert message.parse_mode == "HTML"
    assert message.text == "\n".join(
        [
            f"<b>Today, {_weekday(day)}</b>",
            "",
            "<b>🔴 Overdue</b>",
            "<b>Pay rent</b>  ·  P2",
            f"<i>was due {_day_month(yesterday)} · #{overdue}</i>",
            "",
            "<b>📅 Today</b>",
            "<b>Call Ann</b>  ·  P1",
            f"<i>18:00 · #{due}</i>",
            "",
            "<b>🗓 Events</b>",
            "09:00–09:30  <b>Stand &amp; up</b>",
        ]
    )
    assert _buttons(message) == [
        [("✓ Pay rent", f"done:{overdue}:d"), ("✓ Call Ann", f"done:{due}:d")]
    ]


async def test_today_empty_in_html(sessions, linked):
    telegram = await feed(sessions, _says("/today"))

    assert _texts(telegram) == [
        f"<b>Today, {_weekday(_kyiv_today())}</b>\n\n"
        "No tasks due today.\n\n"
        "<b>🗓 Events</b>\n"
        "No events today."
    ]
    assert telegram.sent()[0].reply_markup is None


def _visible(text: str) -> str:
    """What Telegram shows of an HTML message: no tags, entities decoded."""
    return html.unescape(re.sub(r"<[^>]+>", "", text))


async def test_today_long_list_fits_and_says_how_many_more(sessions, linked):
    uid = linked["id"]
    day = _kyiv_today()
    async with sessions() as s:
        for n in range(25):
            await task_service.create_task(
                s, uid, title=f"{n:02} " + "&" * 150, due_at=_local(day, time(23, 30))
            )
        for n in range(35):
            begins = _local(day, time(0)) + timedelta(minutes=15 * n)
            await schedule_service.create_event(
                s,
                uid,
                title=f"{n:02} " + "<" * 150,
                start_time=begins,
                end_time=begins + timedelta(minutes=10),
            )
        await s.commit()

    telegram = await feed(sessions, _says("/today"))

    [reply] = _texts(telegram)
    assert reply is not None and _tg_len(_visible(reply)) <= TELEGRAM_LIMIT
    tasks, events = reply.split("<b>🗓 Events</b>\n")
    shown_tasks = tasks.count("<i>")
    shown_events = sum(1 for line in events.split("\n") if _EVENT_LINE.match(line))
    assert shown_tasks + _hidden(tasks.strip().split("\n")[-1]) == 25
    assert shown_events + _hidden(events.split("\n")[-1]) == 35
    buttons = [b for row in _buttons(telegram.sent()[0]) for b in row]
    assert len(buttons) == shown_tasks


async def test_add_reply_in_html_escapes_the_title(sessions, linked):
    telegram = await feed(sessions, _says("/add <i>x</i> & co !1"))

    [reply] = _texts(telegram)
    [task_id] = re.findall(r"#(\d+)", reply or "")
    assert reply == f"✅ Added <b>&lt;i&gt;x&lt;/i&gt; &amp; co</b>\n<i>P1 · #{task_id}</i>"
    assert telegram.sent()[0].parse_mode == "HTML"


async def test_done_reply_in_html(sessions, linked):
    task = await _task(sessions, linked["id"], "Fish & chips")

    first = await feed(sessions, _says(f"/done {task}"))
    second = await feed(sessions, _says(f"/done {task}"))

    assert _texts(first) == ["✅ Done: <b>Fish &amp; chips</b>"]
    assert _texts(second) == ["Already done: <b>Fish &amp; chips</b>"]


# --- #200: a button edits the list it is under -----------------------------


def _edits(telegram: FakeTelegram) -> list[EditMessageText]:
    return [c for c in telegram.calls if isinstance(c, EditMessageText)]


def _answers(telegram: FakeTelegram) -> list[str | None]:
    return [c.text for c in telegram.answered()]


def _edit_buttons(edit: EditMessageText) -> list[list[tuple[str, str | None]]]:
    markup = edit.reply_markup
    if markup is None:
        return []
    assert isinstance(markup, InlineKeyboardMarkup)
    return [[(b.text, b.callback_data) for b in row] for row in markup.inline_keyboard]


async def test_done_button_edits_the_list_in_place(sessions, linked):
    uid = linked["id"]
    first = await _task(sessions, uid, "First")
    second = await _task(sessions, uid, "Second")

    telegram = await feed(sessions, _press(f"done:{first}:t:0"))

    assert await _status(sessions, uid, first) == TaskStatus.DONE
    assert telegram.sent() == []
    assert _answers(telegram) == ["✅ Done: First"]
    [edit] = _edits(telegram)
    assert (edit.chat_id, edit.message_id, edit.parse_mode) == (TELEGRAM_ID, 5, "HTML")
    assert edit.text is not None and "Second" in edit.text and "First" not in edit.text
    assert _edit_buttons(edit) == [[("✓ Second", f"done:{second}:t:0")]]


async def test_done_button_under_today_edits_today(sessions, linked):
    uid = linked["id"]
    task = await _task(sessions, uid, "Call Ann", due_at=_local(_kyiv_today(), time(23, 59)))

    telegram = await feed(sessions, _press(f"done:{task}:d"))

    [edit] = _edits(telegram)
    assert edit.text is not None and edit.text.startswith("<b>Today, ")
    assert "No tasks due today." in edit.text
    assert edit.reply_markup is None


async def test_done_on_the_only_task_of_the_last_page_shows_the_page_before(sessions, linked):
    uid = linked["id"]
    ids = [await _task(sessions, uid, f"Task {n}") for n in range(9)]

    telegram = await feed(sessions, _press(f"done:{ids[8]}:t:1"))

    [edit] = _edits(telegram)
    assert edit.text is not None and "Task 0" in edit.text and "Task 7" in edit.text
    # Eight left: one page, no page buttons.
    assert all(data != "noop" for row in _edit_buttons(edit) for _, data in row)


async def test_done_on_the_last_open_task_says_none_are_left(sessions, linked):
    task = await _task(sessions, linked["id"], "Only")

    telegram = await feed(sessions, _press(f"done:{task}:t:0"))

    [edit] = _edits(telegram)
    assert edit.text == "No open tasks."
    assert edit.reply_markup is None


async def test_done_on_a_task_closed_on_the_site_refreshes_the_list(sessions, linked):
    """Review focus 3: the list was sent before the task was closed elsewhere."""
    uid = linked["id"]
    closed = await _task(sessions, uid, "Closed on the site")
    other = await _task(sessions, uid, "Still open")
    gone = await _task(sessions, uid, "Deleted on the site")
    async with sessions() as s:
        await service.complete_task(s, uid, closed)
        await task_service.delete_task(s, uid, gone)
        await s.commit()

    already = await feed(sessions, _press(f"done:{closed}:t:0"))
    missing = await feed(sessions, _press(f"done:{gone}:d"))

    assert _answers(already) == ["Already done: Closed on the site"]
    assert already.sent() == []
    [edit] = _edits(already)
    assert _edit_buttons(edit) == [[("✓ Still open", f"done:{other}:t:0")]]
    assert _answers(missing) == ["Not found"]
    assert missing.sent() == []
    [edit] = _edits(missing)
    assert edit.text is not None and edit.text.startswith("<b>Today, ")


# --- #202: Done under a reminder --------------------------------------------


async def test_done_from_a_reminder_closes_the_task_and_edits_the_reminder(sessions, linked):
    uid = linked["id"]
    task = await _task(sessions, uid, "Report")

    telegram = await feed(sessions, _press(f"done:{task}:r"))

    assert await _status(sessions, uid, task) == TaskStatus.DONE
    assert _answers(telegram) == ["✅ Done: Report"]
    [edit] = _edits(telegram)
    assert (edit.text, edit.reply_markup, edit.message_id) == ("✅ Done: <b>Report</b>", None, 5)
    assert telegram.sent() == []


async def test_done_from_a_reminder_on_a_task_closed_on_the_site(sessions, linked):
    uid = linked["id"]
    task = await _task(sessions, uid, "Report")
    async with sessions() as s:
        await service.complete_task(s, uid, task)
        await s.commit()

    telegram = await feed(sessions, _press(f"done:{task}:r"))

    assert _answers(telegram) == ["Already done: Report"]
    [edit] = _edits(telegram)
    assert (edit.text, edit.reply_markup) == ("Already done: <b>Report</b>", None)
    assert bot.SOMETHING_WRONG not in _texts(telegram)


async def test_done_from_a_reminder_on_a_deleted_task(sessions, linked):
    uid = linked["id"]
    task = await _task(sessions, uid, "Report")
    async with sessions() as s:
        await task_service.delete_task(s, uid, task)
        await s.commit()

    telegram = await feed(sessions, _press(f"done:{task}:r"))

    assert _answers(telegram) == ["Not found"]
    [edit] = _edits(telegram)
    assert edit.text == f"Task #{task} not found."
    assert telegram.sent() == []


# --- #202: snooze under a reminder ------------------------------------------


def _now() -> datetime:
    return datetime.now(UTC).replace(microsecond=0)


def _snooze(kind: str, item_id: int, target: datetime, minutes: int) -> Update:
    return _press(f"snz:{kind}:{item_id}:{int(target.timestamp())}:{minutes}")


async def _snoozed(sessions, user_id: int) -> list[Notification]:
    async with sessions() as s:
        rows = await s.scalars(
            select(Notification)
            .where(Notification.user_id == user_id, Notification.dedup_key.contains(":snooze:"))
            .order_by(Notification.id)
        )
        return list(rows)


async def test_snooze_stores_one_reminder_due_later(sessions, linked):
    uid = linked["id"]
    due = _now() + timedelta(hours=2)
    task = await _task(sessions, uid, "Report", due_at=due)

    before = _now()
    telegram = await feed(sessions, _snooze("t", task, due, 15))

    [row] = await _snoozed(sessions, uid)
    assert row.type == "task_due"
    assert (
        before + timedelta(minutes=15)
        <= row.scheduled_at
        <= datetime.now(UTC) + timedelta(minutes=15)
    )
    assert datetime.fromisoformat(row.payload["expires_at"]) == due
    assert row.payload["parse_mode"] == "HTML" and "<b>Report</b>" in row.payload["text"]
    assert row.dedup_key.endswith(":snooze:5")
    # 18:15, or with the day when it is past midnight in Kyiv.
    at = bot._when(row.scheduled_at, datetime.now(KYIV))
    assert _answers(telegram) == [f"⏰ Snoozed until {at}"]
    [edit] = _edits(telegram)
    assert (edit.text, edit.reply_markup) == (f"⏰ Snoozed until {at}: <b>Report</b>", None)
    assert telegram.sent() == []


async def test_snooze_twice_stores_it_once(sessions, linked):
    uid = linked["id"]
    due = _now() + timedelta(hours=2)
    task = await _task(sessions, uid, "Report", due_at=due)

    await feed(sessions, _snooze("t", task, due, 15))
    second = await feed(sessions, _snooze("t", task, due, 60))

    [row] = await _snoozed(sessions, uid)
    assert _answers(second) == [
        f"⏰ Snoozed until {bot._when(row.scheduled_at, datetime.now(KYIV))}"
    ]


async def test_snooze_after_the_deadline_moved_does_nothing(sessions, linked):
    uid = linked["id"]
    due = _now() + timedelta(hours=2)
    task = await _task(sessions, uid, "Report", due_at=due)
    async with sessions() as s:
        (await task_service.get_task(s, uid, task)).due_at = due + timedelta(hours=1)
        await s.commit()

    telegram = await feed(sessions, _snooze("t", task, due, 15))

    assert await _snoozed(sessions, uid) == []
    [edit] = _edits(telegram)
    assert edit.text == (
        "The deadline of <b>Report</b> has moved: a reminder for the new one will come."
    )


async def test_snooze_on_a_closed_or_deleted_task(sessions, linked):
    uid = linked["id"]
    due = _now() + timedelta(hours=2)
    closed = await _task(sessions, uid, "Closed", due_at=due)
    gone = await _task(sessions, uid, "Gone", due_at=due)
    async with sessions() as s:
        await service.complete_task(s, uid, closed)
        await task_service.delete_task(s, uid, gone)
        await s.commit()

    on_closed = await feed(sessions, _snooze("t", closed, due, 15))
    on_gone = await feed(sessions, _snooze("t", gone, due, 15))

    assert await _snoozed(sessions, uid) == []
    assert [e.text for e in _edits(on_closed)] == ["Already done: <b>Closed</b>"]
    assert _answers(on_closed) == ["Already done: Closed"]
    assert [e.text for e in _edits(on_gone)] == ["This task no longer exists."]
    assert bot.SOMETHING_WRONG not in _texts(on_gone)


async def test_snooze_of_another_users_task_is_not_found(sessions, linked, other_user):
    due = _now() + timedelta(hours=2)
    foreign = await _task(sessions, other_user["id"], "Not yours", due_at=due)

    telegram = await feed(sessions, _snooze("t", foreign, due, 15))

    assert [e.text for e in _edits(telegram)] == ["This task no longer exists."]
    assert await _snoozed(sessions, linked["id"]) == []
    assert await _snoozed(sessions, other_user["id"]) == []
    assert await _status(sessions, other_user["id"], foreign) == TaskStatus.TODO


async def test_snooze_too_late_says_so(sessions, linked):
    uid = linked["id"]
    due = _now() + timedelta(minutes=10)
    task = await _task(sessions, uid, "Report", due_at=due)

    telegram = await feed(sessions, _snooze("t", task, due, 15))

    assert await _snoozed(sessions, uid) == []
    assert _answers(telegram) == [
        f"Too late to snooze: it's at {bot._when(due, datetime.now(KYIV))}"
    ]
    assert _edits(telegram) == []


async def test_snooze_event(sessions, linked):
    uid = linked["id"]
    start = _now() + timedelta(hours=2)
    event = await _event(sessions, uid, "Standup", start, start + timedelta(minutes=30))

    telegram = await feed(sessions, _snooze("e", event, start, 60))

    [row] = await _snoozed(sessions, uid)
    assert row.type == "event_start"
    assert datetime.fromisoformat(row.payload["expires_at"]) == start
    [edit] = _edits(telegram)
    assert edit.text is not None and edit.text.endswith(": <b>Standup</b>")


async def test_snooze_event_by_five_minutes(sessions, linked):
    uid = linked["id"]
    start = _now() + timedelta(minutes=15)
    event = await _event(sessions, uid, "Standup", start, start + timedelta(minutes=30))

    before = _now()
    await feed(sessions, _snooze("e", event, start, 5))

    [row] = await _snoozed(sessions, uid)
    assert (
        before + timedelta(minutes=5)
        <= row.scheduled_at
        <= datetime.now(UTC) + timedelta(minutes=5)
    )


async def test_snooze_after_the_deadline_was_removed_says_so(sessions, linked):
    """Review of #202 (#277): no reminder comes for a removed deadline, so
    the reminder does not promise one."""
    uid = linked["id"]
    due = _now() + timedelta(hours=2)
    task = await _task(sessions, uid, "Report", due_at=due)
    async with sessions() as s:
        (await task_service.get_task(s, uid, task)).due_at = None
        await s.commit()

    telegram = await feed(sessions, _snooze("t", task, due, 15))

    assert await _snoozed(sessions, uid) == []
    [edit] = _edits(telegram)
    assert edit.text == "The deadline of <b>Report</b> was removed."
    assert _answers(telegram) == ["The deadline of Report was removed."]


@pytest.mark.parametrize("kind", ["t", "e"])
async def test_snooze_after_a_move_into_the_past_promises_no_reminder(sessions, linked, kind):
    """#277: a deadline or start moved to a time already past gets no reminder."""
    uid = linked["id"]
    target = _now() + timedelta(hours=2)
    moved = _now() - timedelta(hours=1)
    async with sessions() as s:
        if kind == "t":
            item = await task_service.create_task(s, uid, title="Report", due_at=moved)
        else:
            item = await schedule_service.create_event(
                s, uid, title="Report", start_time=moved, end_time=moved + timedelta(minutes=30)
            )
        await s.commit()
        item_id = item.id

    telegram = await feed(sessions, _snooze(kind, item_id, target, 15))

    assert await _snoozed(sessions, uid) == []
    [edit] = _edits(telegram)
    when = bot._when(moved, datetime.now(KYIV))
    what = "The deadline of <b>Report</b>" if kind == "t" else "<b>Report</b>"
    assert edit.text == f"{what} has moved to {when}."
    assert "will come" not in (edit.text or "")


@pytest.mark.parametrize("kind", ["t", "e"])
async def test_snooze_after_a_move_with_reminders_off_promises_no_reminder(sessions, linked, kind):
    """#277: a deadline or start moved ahead gets no reminder while the user
    has that kind of reminder turned off, so none is promised."""
    uid = linked["id"]
    target = _now() + timedelta(hours=2)
    moved = _now() + timedelta(hours=5)
    setting = "remind_task_due" if kind == "t" else "remind_event_start"
    async with sessions() as s:
        await s.execute(
            text(f"UPDATE user_settings SET {setting} = false WHERE user_id = :u"), {"u": uid}
        )
        if kind == "t":
            item = await task_service.create_task(s, uid, title="Report", due_at=moved)
        else:
            item = await schedule_service.create_event(
                s, uid, title="Report", start_time=moved, end_time=moved + timedelta(minutes=30)
            )
        await s.commit()
        item_id = item.id

    telegram = await feed(sessions, _snooze(kind, item_id, target, 15))

    assert await _snoozed(sessions, uid) == []
    [edit] = _edits(telegram)
    when = bot._when(moved, datetime.now(KYIV))
    what = "The deadline of <b>Report</b>" if kind == "t" else "<b>Report</b>"
    assert edit.text == f"{what} has moved to {when}."


@pytest.mark.parametrize(
    ("kind", "gone"), [("t", "This task no longer exists."), ("e", "This event no longer exists.")]
)
async def test_snooze_with_a_forged_id_beyond_int4_is_gone(sessions, linked, kind, gone):
    """#277: tasks.id and schedule_events.id are 4-byte integers; a larger id
    is no task or event, as in complete(), not "Something went wrong"."""
    telegram = await feed(sessions, _press(f"snz:{kind}:9999999999:1:15"))

    assert [e.text for e in _edits(telegram)] == [gone]
    assert telegram.sent() == []


async def test_snooze_after_unlink_says_not_linked_as_done_does(sessions, linked):
    """#277: under a reminder, Done and snooze answer an unlinked account the
    same way: a message that says how to connect again."""
    uid = linked["id"]
    due = _now() + timedelta(hours=2)
    task = await _task(sessions, uid, "Report", due_at=due)
    async with sessions() as s:
        await service.unlink(s, uid)
        await s.commit()

    on_snooze = await feed(sessions, _snooze("t", task, due, 15))
    on_done = await feed(sessions, _press(f"done:{task}:r"))

    for telegram in (on_snooze, on_done):
        assert _answers(telegram) == [None]
        assert _texts(telegram) == [bot.NOT_LINKED]
        assert _edits(telegram) == []
    assert await _snoozed(sessions, uid) == []


@pytest.mark.parametrize("change", ["moved", "deleted"])
async def test_snooze_on_an_event_changed_before_the_press(sessions, linked, change):
    """#277: the event was moved or deleted after its reminder was sent."""
    uid = linked["id"]
    start = _now() + timedelta(hours=2)
    event = await _event(sessions, uid, "Standup", start, start + timedelta(minutes=30))
    async with sessions() as s:
        if change == "moved":
            later = start + timedelta(hours=1)
            await schedule_service.update_event(
                s, uid, event, {"start_time": later, "end_time": later + timedelta(minutes=30)}
            )
        else:
            await schedule_service.delete_event(s, uid, event)
        await s.commit()

    telegram = await feed(sessions, _snooze("e", event, start, 15))

    assert await _snoozed(sessions, uid) == []
    [edit] = _edits(telegram)
    assert edit.text == (
        "<b>Standup</b> has moved: a reminder for the new time will come."
        if change == "moved"
        else "This event no longer exists."
    )
    assert bot.SOMETHING_WRONG not in _texts(telegram)


async def test_two_simultaneous_snoozes_under_one_message_store_one_row(
    sessions, linked, monkeypatch
):
    """#277: both presses pass the "pressed before" check before either
    stores the row; the unique dedup key keeps one, and both answer with it."""
    uid = linked["id"]
    due = _now() + timedelta(hours=2)
    task = await _task(sessions, uid, "Report", due_at=due)
    both_checked = asyncio.Barrier(2)
    original = reminders.create_notification

    async def create_after_both_checked(*args, **kwargs):
        await asyncio.wait_for(both_checked.wait(), timeout=5)
        return await original(*args, **kwargs)

    monkeypatch.setattr(reminders, "create_notification", create_after_both_checked)

    first, second = await asyncio.gather(
        feed(sessions, _snooze("t", task, due, 15)), feed(sessions, _snooze("t", task, due, 60))
    )

    [row] = await _snoozed(sessions, uid)
    at = bot._when(row.scheduled_at, datetime.now(KYIV))
    assert _answers(first) == _answers(second) == [f"⏰ Snoozed until {at}"]
    assert bot.SOMETHING_WRONG not in _texts(first) + _texts(second)


async def _send_now(sessions, row: Notification, telegram: FakeTelegram) -> None:
    """Send the stored reminder the way the worker does."""
    bot_ = Bot(token="42:test-token", session=telegram)
    await channels.telegram_channel(sessions, bot_, is_current=reminders.still_current)(row)


@pytest.mark.parametrize("change", ["closed", "deleted", "moved earlier", "moved later"])
async def test_snoozed_reminder_is_not_sent_once_the_task_changed(sessions, linked, change):
    """Review of #202: the task changed between the snooze and its time."""
    uid = linked["id"]
    due = _now() + timedelta(hours=2)
    task = await _task(sessions, uid, "Report", due_at=due)
    await feed(sessions, _snooze("t", task, due, 15))
    [row] = await _snoozed(sessions, uid)
    async with sessions() as s:
        if change == "closed":
            await service.complete_task(s, uid, task)
        elif change == "deleted":
            await task_service.delete_task(s, uid, task)
        else:
            shift = timedelta(minutes=-90 if change == "moved earlier" else 60)
            (await task_service.get_task(s, uid, task)).due_at = due + shift
        await s.commit()

    telegram = FakeTelegram()
    with pytest.raises(channels.ReminderOutdated):
        await _send_now(sessions, row, telegram)

    assert telegram.sent() == []


async def test_snoozed_reminder_of_a_moved_event_is_not_sent(sessions, linked):
    uid = linked["id"]
    start = _now() + timedelta(hours=2)
    event = await _event(sessions, uid, "Standup", start, start + timedelta(minutes=30))
    await feed(sessions, _snooze("e", event, start, 15))
    [row] = await _snoozed(sessions, uid)
    async with sessions() as s:
        await schedule_service.delete_event(s, uid, event)
        await s.commit()

    telegram = FakeTelegram()
    with pytest.raises(channels.ReminderOutdated):
        await _send_now(sessions, row, telegram)

    assert telegram.sent() == []


async def test_snoozed_reminder_is_sent_with_buttons(sessions, linked):
    """It can be snoozed again; which snoozes fit is tested with the channel."""
    uid = linked["id"]
    due = _now() + timedelta(hours=2)
    task = await _task(sessions, uid, "Report", due_at=due)
    await feed(sessions, _snooze("t", task, due, 15))
    [row] = await _snoozed(sessions, uid)

    telegram = FakeTelegram()
    await _send_now(sessions, row, telegram)

    [message] = telegram.sent()
    assert [text for line in _buttons(message) for text, _ in line] == [
        "✓ Done",
        "⏰ 15 min",
        "⏰ 1 h",
    ]


async def test_page_buttons_edit_the_message(sessions, linked):
    uid = linked["id"]
    ids = [await _task(sessions, uid, f"Task {n}") for n in range(10)]

    telegram = await feed(sessions, _press("tasks:1"))

    assert telegram.sent() == []
    assert len(telegram.answered()) == 1
    [edit] = _edits(telegram)
    assert edit.text is not None and "Task 8" in edit.text and "Task 7" not in edit.text
    assert _edit_buttons(edit) == [
        [("✓ Task 8", f"done:{ids[8]}:t:1"), ("✓ Task 9", f"done:{ids[9]}:t:1")],
        [("‹", "tasks:0"), ("2/2", "noop")],
    ]


async def test_page_counter_button_does_nothing(sessions, linked):
    telegram = await feed(sessions, _press("noop"))

    assert len(telegram.answered()) == 1
    assert telegram.sent() == [] and _edits(telegram) == []


async def test_old_done_button_still_sends_a_message(sessions, linked):
    """Lists sent before #200 carry done:<id>: they keep working the old way."""
    uid = linked["id"]
    task = await _task(sessions, uid, "Old list")

    telegram = await feed(sessions, _press(f"done:{task}"))

    assert await _status(sessions, uid, task) == TaskStatus.DONE
    assert _texts(telegram) == ["✅ Done: <b>Old list</b>"]
    assert _edits(telegram) == []


class _ListUnchanged(FakeTelegram):
    """Telegram refuses an edit that would change nothing."""

    async def make_request(self, bot, method, timeout=None):  # type: ignore[no-untyped-def]
        if isinstance(method, EditMessageText):
            self.calls.append(method)
            raise TelegramBadRequest(method=method, message="Bad Request: message is not modified")
        return await super().make_request(bot, method, timeout)


async def test_a_refused_edit_is_not_something_wrong(sessions, linked, caplog):
    uid = linked["id"]
    task = await _task(sessions, uid, "Done twice")

    telegram = await feed(sessions, _press(f"done:{task}:t:0"), telegram=_ListUnchanged())

    assert await _status(sessions, uid, task) == TaskStatus.DONE
    assert bot.SOMETHING_WRONG not in _texts(telegram)
    assert _answers(telegram) == ["✅ Done: Done twice"]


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
        f"<b>{_weekday(day_1)}</b>\n"
        "09:00–10:00  <b>Standup</b>\n"
        "14:00–15:00  <b>Review</b>\n\n"
        f"<b>{_weekday(day_3)}</b>\n"
        "23:00–01:00  <b>Night shift</b>"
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
    assert reply is not None and _tg_len(_visible(reply)) <= TELEGRAM_LIMIT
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
    assert reply is not None and _tg_len(_visible(reply)) <= TELEGRAM_LIMIT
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
    assert reply is not None and _tg_len(_visible(reply)) <= TELEGRAM_LIMIT
    # A page of eight, the rest on the next pages.
    assert reply.count("<i>") == 8
    assert _buttons(telegram.sent()[0])[-1] == [("1/3", "noop"), ("›", "tasks:1")]


async def test_titles_with_newlines_stay_on_one_line(sessions, linked):
    uid = linked["id"]
    day = _kyiv_today() + timedelta(days=1)
    task_id = await _task(sessions, uid, "Buy\nmilk  and\tbread")
    await _event(sessions, uid, "Stand\n\nup", _local(day, time(9)), _local(day, time(10)))

    tasks = await feed(sessions, _says("/tasks"))
    schedule = await feed(sessions, _says("/schedule"))

    assert _texts(tasks) == [
        f"<b>📌 No date</b>\n<b>Buy milk and bread</b>  ·  P3\n<i>#{task_id}</i>"
    ]
    assert _buttons(tasks.sent()[0]) == [[("✓ Buy milk and bread", f"done:{task_id}:t:0")]]
    assert _texts(schedule) == [f"<b>{_weekday(day)}</b>\n09:00–10:00  <b>Stand up</b>"]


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
        f"✅ Added <b>Write report</b>\n<i>P1 · due {_weekday(tomorrow)} 18:00 · #{report.id}</i>"
    ]
    assert _texts(plain) == [f"✅ Added <b>Someday</b>\n<i>P3 · #{someday.id}</i>"]


async def test_add_error_answers_and_creates_nothing(sessions, db_engine, linked):
    bad_date = await feed(sessions, _says("/add Call Ann 31.02"))
    empty = await feed(sessions, _says("/add"))

    # HTML: the < and > of "<title>" escaped.
    usage = html.escape(USAGE, quote=False)
    assert "&lt;title&gt;" in usage
    assert _texts(bad_date) == [f'Can\'t read the date or time "31.02". {usage}']
    assert _texts(empty) == [usage]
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

    assert _texts(done) == ["✅ Done: <b>Finish me</b>"]
    assert _texts(again) == ["Already done: <b>Finish me</b>"]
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

    assert [(a.callback_query_id, a.text) for a in first.answered()] == [
        ("cb-1", "✅ Done: Press me")
    ]
    assert _texts(first) == ["✅ Done: <b>Press me</b>"]
    assert [a.text for a in second.answered()] == ["Already done: Press me"]
    assert _texts(second) == ["Already done: <b>Press me</b>"]
    assert [a.text for a in missing.answered()] == ["Not found"]
    assert _texts(missing) == ["Task #999999999 not found."]
    assert await _status(sessions, uid, task_id) == TaskStatus.DONE


@pytest.mark.parametrize(
    "data",
    [
        "done:abc",
        "done:0",
        "done:",
        "done:-1",
        "other:1",
        "done:1:x",
        "done:1:t:",
        "done:1:t:1234567",
        "tasks:",
        "tasks:-1",
        "tasks:1234567",
        "noop",
        "snz:t:1:1:5",
        "snz:x:1:1:15",
        "snz:t:0:1:15",
        "snz:t:1:123456789012:15",
    ],
)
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

    assert _texts(telegram) == ["✅ Done: <b>Press me</b>"]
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
    for command in ["/today", "/tasks", "/add", "/done", "/schedule", "/habits", "/help"]:
        assert command in bot.HELP
    assert "/add Write report !1 tomorrow 18:00" in bot.HELP
    assert "Send or forward any text" in bot.HELP
    assert [c.command for c in bot.COMMANDS] == [
        "today",
        "tasks",
        "add",
        "done",
        "schedule",
        "habits",
        "help",
    ]


async def test_unknown_text(sessions, user):
    assert _texts(await feed(sessions, _says("hello"))) == [bot.NOT_LINKED]

    await _link(sessions, user["id"])

    assert _texts(await feed(sessions, _says("/nope"))) == [bot.UNKNOWN]
    # A sticker: no text, no caption.
    sticker = message_update(None, user_id=TELEGRAM_ID)
    assert _texts(await feed(sessions, sticker)) == [bot.UNKNOWN]
    # Any other text is offered as a task (#203).
    [draft] = _texts(await feed(sessions, _says("hello")))
    assert draft is not None and "<b>hello</b>" in draft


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


def test_description_names_what_the_bot_does():
    """The text before Start is the bot's only pitch: it names each thing the
    bot does, quick add (#203), reminder buttons (#202) and habits (#201)
    included, not only the commands of #31. It fails when a feature drops out
    of the text; whether each claim is true is for review to check."""
    text = bot.DESCRIPTION.lower()
    for feature in (
        "today's tasks",
        "forward",  # quick add: a sent or forwarded message becomes a task
        "habits",
        # Reminder buttons (#202), without promising both on every one: Done
        # is on task reminders only, and a late one may offer no snooze.
        "buttons to finish or snooze",
        "morning plan",
        "evening summary",
        "habits not yet marked",  # the habit reminder (#201)
    ):
        assert feature in text, feature
    assert "habits" in bot.SHORT_DESCRIPTION.lower()
    # Quick add reads a message's text or caption only (on_other), as HELP
    # says: a sticker or a voice message is not a task.
    assert "any text" in text and "any message" not in text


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


async def test_the_menu_button_opens_the_site(monkeypatch):
    """The Mini App (#204): one tap in the chat opens TaskFlow."""
    monkeypatch.setattr(settings, "APP_URL", "https://taskflow.example.com")
    telegram = FakeTelegram()

    await bot.publish_menu_button(Bot(token="42:test-token", session=telegram))

    [call] = telegram.calls
    assert isinstance(call, SetChatMenuButton)
    # No chat: the button of every private chat with the bot.
    assert call.chat_id is None
    assert isinstance(call.menu_button, MenuButtonWebApp)
    assert call.menu_button.text == "TaskFlow"
    assert call.menu_button.web_app.url == "https://taskflow.example.com"


async def test_no_web_app_button_without_https(monkeypatch):
    """Telegram opens Mini Apps only over https. The default is set, not just
    left: the bot may have had a button from an earlier address."""
    monkeypatch.setattr(settings, "APP_URL", "http://localhost:5173")
    telegram = FakeTelegram()

    await bot.publish_menu_button(Bot(token="42:test-token", session=telegram))

    [call] = telegram.calls
    assert isinstance(call, SetChatMenuButton)
    assert isinstance(call.menu_button, MenuButtonDefault)


class _MenuButtonDown(FakeTelegram):
    async def make_request(self, bot, method, timeout=None):  # type: ignore[no-untyped-def]
        self.calls.append(method)
        raise TelegramNetworkError(method=method, message="unreachable")


async def test_publish_menu_button_failure_does_not_stop_the_bot(caplog):
    telegram = _MenuButtonDown()

    await bot.publish_menu_button(Bot(token="42:test-token", session=telegram))

    assert len(telegram.calls) == 1
    assert any(r.exc_info for r in caplog.records)
