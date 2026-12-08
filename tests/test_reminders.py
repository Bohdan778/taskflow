"""Reminders (#32): the scheduler stores one Notification per reminder that is
due, for users with a linked Telegram account, and running it again (or
twice at once) stores nothing more.

Deadlines and starts are set relative to now; the scheduler compares them
with the database clock, the same clock as this machine's."""

import asyncio
from datetime import UTC, datetime, timedelta
from zoneinfo import ZoneInfo

import pytest
from sqlalchemy import select
from sqlalchemy.ext.asyncio import async_sessionmaker

from app.modules.notifications.models import Notification
from app.modules.reminders import service as reminders
from app.modules.telegram.models import TelegramAccount

SETTINGS = "/api/v1/users/me/settings"
TASKS = "/api/v1/tasks"
EVENTS = "/api/v1/schedule"
KYIV = ZoneInfo("Europe/Kyiv")


@pytest.fixture
def sessions(db_engine):
    return async_sessionmaker(db_engine, expire_on_commit=False)


@pytest.fixture
async def linked(client, sessions, user):
    """The user, in Kyiv, with Telegram linked."""
    r = await client.patch(SETTINGS, json={"timezone": "Europe/Kyiv"}, headers=user["headers"])
    assert r.status_code == 200, r.text
    async with sessions() as s:
        s.add(TelegramAccount(user_id=user["id"], telegram_user_id=777, chat_id=777))
        await s.commit()
    return user


def _iso(when: datetime) -> str:
    return when.isoformat().replace("+00:00", "Z")


async def _task(client, user, due_in: timedelta | None, title: str = "Write report") -> int:
    body: dict = {"title": title}
    if due_in is not None:
        body["due_at"] = _iso(datetime.now(UTC).replace(microsecond=0) + due_in)
    r = await client.post(TASKS, json=body, headers=user["headers"])
    assert r.status_code == 200, r.text
    return r.json()["id"]


async def _event(client, user, starts_in: timedelta, title: str = "Standup") -> int:
    start = datetime.now(UTC).replace(microsecond=0) + starts_in
    body = {
        "title": title,
        "start_time": _iso(start),
        "end_time": _iso(start + timedelta(minutes=30)),
    }
    r = await client.post(EVENTS, json=body, headers=user["headers"])
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def _run(sessions, schedule) -> int:
    async with sessions() as s:
        found = await schedule(s)
        await s.commit()
        return found


async def _stored(sessions, type_: str) -> list[Notification]:
    async with sessions() as s:
        rows = await s.scalars(
            select(Notification).where(Notification.type == type_).order_by(Notification.id)
        )
        return list(rows)


async def _settings(client, user, **fields) -> None:
    r = await client.patch(SETTINGS, json=fields, headers=user["headers"])
    assert r.status_code == 200, r.text


# --- task deadlines -----------------------------------------------------------


async def test_task_due_within_lead_creates_one(client, sessions, linked):
    task_id = await _task(client, linked, timedelta(minutes=30))

    assert await _run(sessions, reminders.schedule_task_due) == 1

    [n] = await _stored(sessions, reminders.TASK_DUE)
    assert n.user_id == linked["id"]
    assert n.scheduled_at <= datetime.now(UTC)
    assert n.payload["task_id"] == task_id
    due = datetime.fromisoformat(n.payload["due_at"])
    assert n.dedup_key == f"task_due:{task_id}:{int(due.timestamp())}"
    text = n.payload["text"]
    assert "Write report" in text and f"#{task_id}" in text
    assert f"{due.astimezone(KYIV):%H:%M}" in text  # the user's local time


async def test_task_due_outside_lead_creates_none(client, sessions, linked):
    await _task(client, linked, timedelta(hours=2))
    assert await _run(sessions, reminders.schedule_task_due) == 0
    assert await _stored(sessions, reminders.TASK_DUE) == []


async def test_custom_lead(client, sessions, linked):
    await _settings(client, linked, task_due_lead_minutes=180)
    await _task(client, linked, timedelta(hours=2))
    assert await _run(sessions, reminders.schedule_task_due) == 1


async def test_rerun_is_idempotent(client, sessions, linked):
    await _task(client, linked, timedelta(minutes=30))
    assert await _run(sessions, reminders.schedule_task_due) == 1
    assert await _run(sessions, reminders.schedule_task_due) == 0
    assert len(await _stored(sessions, reminders.TASK_DUE)) == 1


async def test_concurrent_runs_create_one(client, sessions, linked):
    await _task(client, linked, timedelta(minutes=30))
    await asyncio.gather(*(_run(sessions, reminders.schedule_task_due) for _ in range(2)))
    assert len(await _stored(sessions, reminders.TASK_DUE)) == 1


async def test_moved_deadline_reminds_again(client, sessions, linked):
    task_id = await _task(client, linked, timedelta(minutes=30))
    await _run(sessions, reminders.schedule_task_due)
    new_due = _iso(datetime.now(UTC).replace(microsecond=0) + timedelta(minutes=45))
    r = await client.patch(
        f"{TASKS}/{task_id}", json={"due_at": new_due}, headers=linked["headers"]
    )
    assert r.status_code == 200, r.text

    assert await _run(sessions, reminders.schedule_task_due) == 1
    assert len({n.dedup_key for n in await _stored(sessions, reminders.TASK_DUE)}) == 2


async def test_lead_change_does_not_remind_again(client, sessions, linked):
    await _task(client, linked, timedelta(minutes=30))
    await _run(sessions, reminders.schedule_task_due)
    await _settings(client, linked, task_due_lead_minutes=90)

    assert await _run(sessions, reminders.schedule_task_due) == 0
    assert len(await _stored(sessions, reminders.TASK_DUE)) == 1


async def test_late_run_still_reminds_before_target(client, sessions, linked):
    # Its reminder was due 50 minutes ago (a stopped worker): sent once, now.
    await _task(client, linked, timedelta(minutes=10))
    assert await _run(sessions, reminders.schedule_task_due) == 1


async def test_past_target_never_reminds(client, sessions, linked):
    await _task(client, linked, timedelta(minutes=-10))
    assert await _run(sessions, reminders.schedule_task_due) == 0


async def test_done_task_and_no_due_skipped(client, sessions, linked):
    done = await _task(client, linked, timedelta(minutes=30))
    r = await client.patch(
        f"{TASKS}/{done}/status", json={"status": "done"}, headers=linked["headers"]
    )
    assert r.status_code == 200, r.text
    await _task(client, linked, None)

    assert await _run(sessions, reminders.schedule_task_due) == 0


async def test_unlinked_user_skipped(client, sessions, user):
    await _task(client, user, timedelta(minutes=30))
    assert await _run(sessions, reminders.schedule_task_due) == 0


async def test_disabled_switch_skipped(client, sessions, linked):
    await _settings(client, linked, remind_task_due=False)
    await _task(client, linked, timedelta(minutes=30))
    assert await _run(sessions, reminders.schedule_task_due) == 0


async def test_only_linked_users_are_reminded(client, sessions, linked, other_user):
    await _task(client, linked, timedelta(minutes=30))
    await _task(client, other_user, timedelta(minutes=30))  # not linked

    assert await _run(sessions, reminders.schedule_task_due) == 1
    [n] = await _stored(sessions, reminders.TASK_DUE)
    assert n.user_id == linked["id"]


# --- event starts -------------------------------------------------------------


async def test_event_start_within_lead_creates_one(client, sessions, linked):
    event_id = await _event(client, linked, timedelta(minutes=10))

    assert await _run(sessions, reminders.schedule_event_start) == 1

    [n] = await _stored(sessions, reminders.EVENT_START)
    start = datetime.fromisoformat(n.payload["start_time"])
    assert n.payload["event_id"] == event_id
    assert n.dedup_key == f"event_start:{event_id}:{int(start.timestamp())}"
    assert "Standup" in n.payload["text"]
    assert f"{start.astimezone(KYIV):%H:%M}" in n.payload["text"]


async def test_event_start_outside_lead_creates_none(client, sessions, linked):
    await _event(client, linked, timedelta(minutes=30))
    assert await _run(sessions, reminders.schedule_event_start) == 0


async def test_event_start_custom_lead(client, sessions, linked):
    await _settings(client, linked, event_start_lead_minutes=60)
    await _event(client, linked, timedelta(minutes=30))
    assert await _run(sessions, reminders.schedule_event_start) == 1


async def test_event_start_idempotent(client, sessions, linked):
    await _event(client, linked, timedelta(minutes=10))
    assert await _run(sessions, reminders.schedule_event_start) == 1
    assert await _run(sessions, reminders.schedule_event_start) == 0
    assert len(await _stored(sessions, reminders.EVENT_START)) == 1


async def test_event_start_switch_off(client, sessions, linked):
    await _settings(client, linked, remind_event_start=False)
    await _event(client, linked, timedelta(minutes=10))
    assert await _run(sessions, reminders.schedule_event_start) == 0


async def test_started_event_not_reminded(client, sessions, linked):
    await _event(client, linked, timedelta(minutes=-5))
    assert await _run(sessions, reminders.schedule_event_start) == 0
