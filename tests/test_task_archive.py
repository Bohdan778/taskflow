"""The archive job: finished tasks and open ones whose deadline day is over
are archived once the owner's day ends, in their timezone."""

import asyncio
from datetime import UTC, datetime, timedelta
from zoneinfo import ZoneInfo

import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import async_sessionmaker

from app import worker
from app.modules.tasks import service

SETTINGS = "/api/v1/users/me/settings"


@pytest.fixture
def sessions(db_engine):
    return async_sessionmaker(db_engine, expire_on_commit=False)


def day_start(zone: str) -> datetime:
    """The start of today in zone, as a UTC instant."""
    tz = ZoneInfo(zone)
    today = datetime.now(tz).date()
    return datetime.combine(today, datetime.min.time(), tzinfo=tz).astimezone(UTC)


async def _task(client, headers, **fields) -> int:
    r = await client.post("/api/v1/tasks", json={"title": "T", **fields}, headers=headers)
    assert r.status_code == 200, r.text
    return r.json()["id"]


async def _set(sessions, task_id: int, **columns) -> None:
    """Write columns straight into the row: updated_at too, which the ORM
    would move to now()."""
    names = ", ".join(f"{name} = :{name}" for name in columns)
    if "status" in columns:
        names = names.replace("status = :status", "status = CAST(:status AS task_status)")
    async with sessions() as s:
        await s.execute(
            text(f"UPDATE tasks SET {names} WHERE id = :id"), {**columns, "id": task_id}
        )
        await s.commit()


async def _status(sessions, task_id: int) -> tuple[str, datetime | None]:
    async with sessions() as s:
        row = (
            await s.execute(
                text("SELECT status::text, completed_at FROM tasks WHERE id = :id"),
                {"id": task_id},
            )
        ).one()
    return row[0], row[1]


async def _archive(sessions) -> int:
    return await asyncio.to_thread(worker.archive_tasks.run)


async def test_done_before_today_is_archived_with_history(client, user, sessions):
    start = day_start("UTC")
    done_at = start - timedelta(hours=2)
    task_id = await _task(client, user["headers"])
    await _set(sessions, task_id, status="done", completed_at=done_at, updated_at=done_at)

    assert await _archive(sessions) == 1

    assert await _status(sessions, task_id) == ("archived", done_at)
    async with sessions() as s:
        last = (
            await s.execute(
                text(
                    "SELECT old_status::text, new_status::text FROM task_status_history "
                    "WHERE task_id = :id ORDER BY id DESC LIMIT 1"
                ),
                {"id": task_id},
            )
        ).one()
    assert tuple(last) == ("done", "archived")


async def test_done_today_stays_until_the_day_ends(client, user, sessions):
    task_id = await _task(client, user["headers"])
    r = await client.patch(
        f"/api/v1/tasks/{task_id}/status", json={"status": "done"}, headers=user["headers"]
    )
    assert r.status_code == 200, r.text

    assert await _archive(sessions) == 0
    assert (await _status(sessions, task_id))[0] == "done"


async def test_open_task_whose_deadline_day_is_over_is_archived(client, user, sessions):
    start = day_start("UTC")
    todo = await _task(client, user["headers"])
    doing = await _task(client, user["headers"])
    for task_id, status in ((todo, "todo"), (doing, "in_progress")):
        await _set(
            sessions,
            task_id,
            status=status,
            due_at=start - timedelta(minutes=1),
            updated_at=start - timedelta(days=2),
        )

    assert await _archive(sessions) == 2

    assert await _status(sessions, todo) == ("archived", None)
    assert await _status(sessions, doing) == ("archived", None)


async def test_open_task_due_today_or_later_stays(client, user, sessions):
    start = day_start("UTC")
    due_today = await _task(client, user["headers"])
    no_deadline = await _task(client, user["headers"])
    await _set(sessions, due_today, due_at=start, updated_at=start - timedelta(days=2))
    await _set(sessions, no_deadline, updated_at=start - timedelta(days=2))

    assert await _archive(sessions) == 0
    assert (await _status(sessions, due_today))[0] == "todo"
    assert (await _status(sessions, no_deadline))[0] == "todo"


async def test_task_taken_out_of_the_archive_today_stays_out(client, user, sessions):
    start = day_start("UTC")
    task_id = await _task(client, user["headers"])
    await _set(
        sessions,
        task_id,
        status="archived",
        due_at=start - timedelta(days=1),
        updated_at=start - timedelta(hours=1),
    )
    # The user restores it without moving the deadline.
    r = await client.patch(
        f"/api/v1/tasks/{task_id}/status", json={"status": "todo"}, headers=user["headers"]
    )
    assert r.status_code == 200, r.text

    assert await _archive(sessions) == 0
    assert (await _status(sessions, task_id))[0] == "todo"


async def test_each_user_s_day_ends_at_their_own_midnight(client, user, other_user, sessions):
    """Kiritimati (UTC+14) and Pago Pago (UTC-11): their days start at two
    different instants, and a task finished between them is from yesterday
    for one owner and from today for the other."""
    zones = {user["id"]: "Pacific/Kiritimati", other_user["id"]: "Pacific/Pago_Pago"}
    for who in (user, other_user):
        r = await client.patch(
            SETTINGS, json={"timezone": zones[who["id"]]}, headers=who["headers"]
        )
        assert r.status_code == 200, r.text
    starts = {uid: day_start(zone) for uid, zone in zones.items()}
    between = min(starts.values()) + (max(starts.values()) - min(starts.values())) / 2
    later = max(starts, key=lambda uid: starts[uid])

    tasks = {}
    for who in (user, other_user):
        task_id = await _task(client, who["headers"])
        await _set(sessions, task_id, status="done", completed_at=between, updated_at=between)
        tasks[who["id"]] = task_id

    assert await _archive(sessions) == 1

    for uid, task_id in tasks.items():
        expected = "archived" if uid == later else "done"
        assert (await _status(sessions, task_id))[0] == expected


async def test_users_to_archive_is_bounded(client, user, other_user, sessions):
    start = day_start("UTC")
    for who in (user, other_user):
        task_id = await _task(client, who["headers"])
        await _set(sessions, task_id, status="done", updated_at=start - timedelta(hours=1))

    async with sessions() as s:
        assert await service.users_to_archive(s, limit=1) == [user["id"]]
        assert await service.users_to_archive(s) == [user["id"], other_user["id"]]


async def test_overview_counts_archived_finished_tasks_as_completed(client, user, sessions):
    start = day_start("UTC")
    done = await _task(client, user["headers"])
    overdue = await _task(client, user["headers"])
    await _set(
        sessions,
        done,
        status="done",
        completed_at=start - timedelta(hours=3),
        updated_at=start - timedelta(hours=3),
    )
    await _set(
        sessions, overdue, due_at=start - timedelta(hours=1), updated_at=start - timedelta(days=1)
    )
    assert await _archive(sessions) == 2

    r = await client.get("/api/v1/analytics/overview", headers=user["headers"])
    assert r.status_code == 200, r.text
    body = r.json()
    assert (body["tasks_total"], body["tasks_completed"], body["tasks_pending"]) == (2, 1, 1)


async def test_user_without_a_settings_row_is_archived_in_the_default_zone(client, user, sessions):
    """A missing user_settings row (users.service.get_settings creates one on
    demand) means the default timezone, not a user the job never sees."""
    start = day_start("UTC")
    done_at = start - timedelta(hours=2)
    task_id = await _task(client, user["headers"])
    await _set(sessions, task_id, status="done", completed_at=done_at, updated_at=done_at)
    async with sessions() as s:
        await s.execute(text("DELETE FROM user_settings"))
        await s.commit()

    assert await _archive(sessions) == 1
    assert (await _status(sessions, task_id))[0] == "archived"
