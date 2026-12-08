"""GET /api/v1/dashboard (#20): the start page's figures for the user's
local day, in the timezone from their settings."""

from datetime import date, datetime, time, timedelta
from zoneinfo import ZoneInfo

import pytest

URL = "/api/v1/dashboard"
# UTC+14 all year: a day there is far from the UTC day, so a dashboard that
# used UTC days would put tasks in the wrong block.
KIRITIMATI = ZoneInfo("Pacific/Kiritimati")


def _local(day: date, at: time, zone: ZoneInfo = KIRITIMATI) -> str:
    return datetime.combine(day, at, tzinfo=zone).isoformat()


def _today(zone: ZoneInfo = KIRITIMATI) -> date:
    return datetime.now(zone).date()


@pytest.fixture
async def kiritimati(client, auth_headers):
    r = await client.patch(
        "/api/v1/users/me/settings",
        json={"timezone": "Pacific/Kiritimati"},
        headers=auth_headers,
    )
    assert r.status_code == 200, r.text
    return auth_headers


async def _task(client, headers, title: str, status: str | None = None, **fields) -> dict:
    r = await client.post("/api/v1/tasks", json={"title": title, **fields}, headers=headers)
    assert r.status_code == 200, r.text
    task = r.json()
    if status is not None:
        r = await client.patch(
            f"/api/v1/tasks/{task['id']}/status", json={"status": status}, headers=headers
        )
        assert r.status_code == 200, r.text
        task = r.json()
    return task


async def _event(client, headers, title: str, start: str, end: str) -> dict:
    r = await client.post(
        "/api/v1/schedule",
        json={"title": title, "start_time": start, "end_time": end},
        headers=headers,
    )
    assert r.status_code == 201, r.text
    return r.json()


def _titles(page: dict) -> list[str]:
    return [task["title"] for task in page["tasks"]]


async def test_requires_login(client):
    assert (await client.get(URL)).status_code == 401


async def test_empty_for_new_user(client, auth_headers):
    r = await client.get(URL, headers=auth_headers)
    assert r.status_code == 200, r.text
    assert r.json() == {
        "date": _today(ZoneInfo("UTC")).isoformat(),
        "timezone": "UTC",
        "today": {"tasks": [], "total": 0},
        "overdue": {"tasks": [], "total": 0},
        "upcoming": {"tasks": [], "total": 0},
        "events_today": [],
        "upcoming_events": {"events": [], "total": 0},
        "board": [
            {"status": "todo", "total": 0, "tasks": []},
            {"status": "in_progress", "total": 0, "tasks": []},
            {"status": "done", "total": 0, "tasks": []},
        ],
        "progress": {"planned": 0, "completed": 0},
    }


async def test_splits_tasks_by_local_day(client, kiritimati):
    today = _today()
    noon = time(12)
    await _task(client, kiritimati, "late today", due_at=_local(today, time(23)))
    await _task(client, kiritimati, "early today", due_at=_local(today, time(0, 30)))
    await _task(client, kiritimati, "yesterday", due_at=_local(today - timedelta(days=1), noon))
    await _task(client, kiritimati, "week ago", due_at=_local(today - timedelta(days=7), noon))
    await _task(client, kiritimati, "tomorrow", due_at=_local(today + timedelta(days=1), noon))
    await _task(client, kiritimati, "in 7 days", due_at=_local(today + timedelta(days=7), noon))
    await _task(client, kiritimati, "in 8 days", due_at=_local(today + timedelta(days=8), noon))
    await _task(client, kiritimati, "no due date")
    await _task(client, kiritimati, "done today", "done", due_at=_local(today, noon))
    await _task(
        client, kiritimati, "archived", "archived", due_at=_local(today - timedelta(days=1), noon)
    )
    await _task(client, kiritimati, "started", "in_progress", due_at=_local(today, time(13)))

    body = (await client.get(URL, headers=kiritimati)).json()
    assert body["date"] == today.isoformat()
    assert body["timezone"] == "Pacific/Kiritimati"
    assert _titles(body["today"]) == ["early today", "started", "late today"]
    assert body["today"]["total"] == 3
    assert _titles(body["overdue"]) == ["week ago", "yesterday"]
    assert body["overdue"]["total"] == 2
    assert _titles(body["upcoming"]) == ["tomorrow", "in 7 days"]
    assert body["upcoming"]["total"] == 2


async def test_lists_are_limited_with_totals(client, kiritimati):
    """A long overdue backlog is counted, not loaded whole, and does not push
    today's tasks out."""
    today = _today()
    for n in range(12):
        due = _local(today - timedelta(days=12 - n), time(9))
        await _task(client, kiritimati, f"old {n:02}", due_at=due)
    await _task(client, kiritimati, "today", due_at=_local(today, time(9)))

    body = (await client.get(URL, headers=kiritimati)).json()
    assert _titles(body["today"]) == ["today"]
    assert len(body["overdue"]["tasks"]) == 10
    assert body["overdue"]["tasks"][0]["title"] == "old 00"
    assert body["overdue"]["total"] == 12


async def test_events_today_and_upcoming(client, kiritimati):
    today = _today()
    tomorrow = today + timedelta(days=1)
    await _event(client, kiritimati, "standup", _local(today, time(10)), _local(today, time(11)))
    await _event(
        client, kiritimati, "planning", _local(tomorrow, time(9)), _local(tomorrow, time(10))
    )
    late = today + timedelta(days=8)
    await _event(client, kiritimati, "far", _local(late, time(9)), _local(late, time(10)))
    yesterday = today - timedelta(days=1)
    await _event(
        client, kiritimati, "past", _local(yesterday, time(9)), _local(yesterday, time(10))
    )

    body = (await client.get(URL, headers=kiritimati)).json()
    assert [e["title"] for e in body["events_today"]] == ["standup"]
    assert [e["title"] for e in body["upcoming_events"]["events"]] == ["planning"]
    assert body["upcoming_events"]["total"] == 1


async def test_events_across_midnight(client, kiritimati):
    """An event running over midnight belongs to every day it touches: today's
    schedule takes one from yesterday, and upcoming (events that start after
    today) does not take one that starts today and ends tomorrow."""
    today = _today()
    yesterday = today - timedelta(days=1)
    tomorrow = today + timedelta(days=1)
    await _event(
        client, kiritimati, "from yesterday", _local(yesterday, time(23)), _local(today, time(1))
    )
    await _event(
        client, kiritimati, "into tomorrow", _local(today, time(23)), _local(tomorrow, time(1))
    )
    await _event(client, kiritimati, "next", _local(tomorrow, time(9)), _local(tomorrow, time(10)))

    body = (await client.get(URL, headers=kiritimati)).json()
    assert [e["title"] for e in body["events_today"]] == ["from yesterday", "into tomorrow"]
    assert [e["title"] for e in body["upcoming_events"]["events"]] == ["next"]
    assert body["upcoming_events"]["total"] == 1


async def test_upcoming_events_are_limited_with_total(client, kiritimati):
    tomorrow = _today() + timedelta(days=1)
    for hour in range(12):
        await _event(
            client,
            kiritimati,
            f"slot {hour:02}",
            _local(tomorrow, time(hour)),
            _local(tomorrow, time(hour, 30)),
        )

    upcoming = (await client.get(URL, headers=kiritimati)).json()["upcoming_events"]
    assert [e["title"] for e in upcoming["events"]] == [f"slot {h:02}" for h in range(10)]
    assert upcoming["total"] == 12


async def test_board_preview(client, auth_headers):
    todo = [await _task(client, auth_headers, f"todo {n}") for n in range(5)]
    await _task(client, auth_headers, "doing", "in_progress")
    await _task(client, auth_headers, "archived", "archived")

    board = (await client.get(URL, headers=auth_headers)).json()["board"]
    assert [(c["status"], c["total"]) for c in board] == [
        ("todo", 5),
        ("in_progress", 1),
        ("done", 0),
    ]
    assert [t["id"] for t in board[0]["tasks"]] == [t["id"] for t in todo[:3]]
    assert _titles(board[1]) == ["doing"]


async def test_daily_progress(client, kiritimati):
    """Planned: tasks due today plus tasks finished today; completed: those
    of them that are done. An overdue task still open is not planned."""
    today = _today()
    await _task(client, kiritimati, "open due today", due_at=_local(today, time(18)))
    await _task(client, kiritimati, "done due today", "done", due_at=_local(today, time(9)))
    await _task(client, kiritimati, "done today, no due date", "done")
    await _task(client, kiritimati, "overdue", due_at=_local(today - timedelta(days=2), time(9)))
    await _task(client, kiritimati, "archived due today", "archived", due_at=_local(today, time(9)))

    body = (await client.get(URL, headers=kiritimati)).json()
    assert body["progress"] == {"planned": 3, "completed": 2}


async def test_shows_only_own_data(client, auth_headers, other_auth_headers):
    today = _today(ZoneInfo("UTC"))
    utc = ZoneInfo("UTC")
    await _task(client, other_auth_headers, "theirs", due_at=_local(today, time(12), utc))
    await _task(client, other_auth_headers, "theirs done", "done")
    await _event(
        client,
        other_auth_headers,
        "their event",
        _local(today, time(10), utc),
        _local(today, time(11), utc),
    )

    body = (await client.get(URL, headers=auth_headers)).json()
    assert body["today"]["total"] == 0
    assert body["events_today"] == []
    assert [c["total"] for c in body["board"]] == [0, 0, 0]
    assert body["progress"] == {"planned": 0, "completed": 0}
