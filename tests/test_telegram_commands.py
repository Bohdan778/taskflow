"""Telegram bot commands (#31): the service data behind /today, /tasks, /week,
/add and /done."""

import asyncio
from datetime import UTC, date, datetime, time, timedelta
from zoneinfo import ZoneInfo

import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import async_sessionmaker

from app.modules.schedule import service as schedule_service
from app.modules.tasks import service as task_service
from app.modules.tasks.models import TaskStatus
from app.modules.telegram import service
from app.modules.telegram.add_command import NewTask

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
    assert [t.id for t in result.tasks] == [overdue, early, in_progress, late]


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
