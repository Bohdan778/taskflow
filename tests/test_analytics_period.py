"""GET /analytics/period (#26): the period in the user's timezone and the task
figures from the status history, not from the current status.

The clock reads 22:30 UTC on Tuesday 10 March 2026: already Wednesday
11 March in Kyiv (UTC+2), the user's timezone in most tests. That week in
Kyiv runs from 2026-03-08T22:00Z to 2026-03-15T22:00Z."""

from datetime import UTC, datetime

import pytest
from sqlalchemy import delete, insert, update

import app.modules.analytics.service as analytics_service
import app.modules.users.service as user_service
from app.modules.tasks.models import Task, TaskStatus, TaskStatusHistory

URL = "/api/v1/analytics/period"
NOW = datetime(2026, 3, 10, 22, 30, tzinfo=UTC)
TODO, DONE, ARCHIVED = TaskStatus.TODO, TaskStatus.DONE, TaskStatus.ARCHIVED


class FixedClock(datetime):
    @classmethod
    def now(cls, tz=None):
        return NOW.astimezone(tz) if tz is not None else NOW.replace(tzinfo=None)


@pytest.fixture(autouse=True)
def fixed_clock(monkeypatch):
    monkeypatch.setattr(user_service, "datetime", FixedClock)
    monkeypatch.setattr(analytics_service, "datetime", FixedClock)


@pytest.fixture
async def kyiv(client, auth_headers):
    r = await client.patch(
        "/api/v1/users/me/settings", json={"timezone": "Europe/Kyiv"}, headers=auth_headers
    )
    assert r.status_code == 200, r.text


def at(value: str) -> datetime:
    return datetime.fromisoformat(value)


async def _task(client, headers, db_engine, created: str, *moves, due: str | None = None):
    """A task created at `created`, then moved through `moves`, each a
    (status, when) pair, with the history written as if it happened then."""
    body = {"title": "t"} | ({"due_at": due} if due else {})
    r = await client.post("/api/v1/tasks", json=body, headers=headers)
    assert r.status_code == 200, r.text
    task_id = r.json()["id"]
    rows = [{"old_status": None, "new_status": TODO, "changed_at": at(created)}]
    for status, when in moves:
        rows.append(
            {"old_status": rows[-1]["new_status"], "new_status": status, "changed_at": at(when)}
        )
    async with db_engine.begin() as conn:
        await conn.execute(delete(TaskStatusHistory).where(TaskStatusHistory.task_id == task_id))
        await conn.execute(insert(TaskStatusHistory), [{"task_id": task_id, **row} for row in rows])
        await conn.execute(
            update(Task)
            .where(Task.id == task_id)
            .values(created_at=at(created), status=rows[-1]["new_status"])
        )
    return task_id


async def _period(client, headers, **params):
    r = await client.get(URL, params=params, headers=headers)
    assert r.status_code == 200, r.text
    return r.json()


# Periods


@pytest.mark.parametrize(
    "params,first,last,granularity",
    [
        ({"period": "week"}, "2026-03-09", "2026-03-15", "day"),
        ({"period": "week", "date": "2026-03-01"}, "2026-02-23", "2026-03-01", "day"),
        ({"period": "month"}, "2026-03-01", "2026-03-31", "day"),
        ({"period": "year", "date": "2025-07-04"}, "2025-01-01", "2025-12-31", "week"),
        ({"start": "2026-01-01", "end": "2026-01-31"}, "2026-01-01", "2026-01-31", "day"),
        ({"start": "2026-01-01", "end": "2026-02-01"}, "2026-01-01", "2026-02-01", "week"),
    ],
)
async def test_period_bounds_are_days_of_the_user(
    client, auth_headers, kyiv, params, first, last, granularity
):
    body = await _period(client, auth_headers, **params)
    assert (body["start"], body["end"], body["granularity"]) == (first, last, granularity)
    assert body["timezone"] == "Europe/Kyiv"


@pytest.mark.parametrize(
    "params",
    [
        {},
        {"period": "day"},
        {"period": "week", "start": "2026-01-01", "end": "2026-01-02"},
        {"start": "2026-01-01"},
        {"date": "2026-01-01"},
        {"start": "2026-01-02", "end": "2026-01-01"},
        {"start": "2025-01-01", "end": "2026-01-02"},
        # Outside EARLIEST_DAY..LATEST_DAY: the period would leave datetime.
        {"period": "week", "date": "0001-01-01"},
        {"period": "year", "date": "9999-12-31"},
        {"start": "9998-12-31", "end": "9999-12-31"},
    ],
)
async def test_bad_period_is_422(client, auth_headers, params):
    r = await client.get(URL, params=params, headers=auth_headers)
    assert r.status_code == 422, r.text


# Task figures


async def test_task_figures_come_from_the_history(client, auth_headers, db_engine, kyiv):
    h, db = auth_headers, db_engine
    # Sunday 23:30 in Kyiv: the week before.
    await _task(client, h, db, "2026-03-08T21:30:00Z")
    # Monday 00:30 in Kyiv: this week; done on Tuesday.
    await _task(client, h, db, "2026-03-08T22:30:00Z", (DONE, "2026-03-10T09:00:00Z"))
    # Created earlier, done on Tuesday 23:30 in Kyiv.
    await _task(client, h, db, "2026-03-01T10:00:00Z", (DONE, "2026-03-10T21:30:00Z"))
    # Done on Monday, reopened on Tuesday: still completed this week.
    await _task(
        client,
        h,
        db,
        "2026-03-01T10:00:00Z",
        (DONE, "2026-03-09T12:00:00Z"),
        (TODO, "2026-03-10T12:00:00Z"),
    )
    # Done twice this week: counted once, on its last day.
    await _task(
        client,
        h,
        db,
        "2026-03-09T08:00:00Z",
        (DONE, "2026-03-09T09:00:00Z"),
        (TODO, "2026-03-09T10:00:00Z"),
        (DONE, "2026-03-10T10:00:00Z"),
    )

    body = await _period(client, h, period="week")

    assert body["tasks"]["created"] == 2
    assert body["tasks"]["completed"] == 4
    # Both tasks created this week were done within it.
    assert body["tasks"]["completion_rate"] == 1.0
    days = {b["start"]: b for b in body["trend"]}
    assert [b["start"] for b in body["trend"]] == [f"2026-03-{d:02}" for d in range(9, 16)]
    assert days["2026-03-09"] == {"start": "2026-03-09", "created": 2, "completed": 1}
    assert days["2026-03-10"] == {"start": "2026-03-10", "created": 0, "completed": 3}
    assert sum(b["created"] for b in body["trend"]) == body["tasks"]["created"]
    assert sum(b["completed"] for b in body["trend"]) == body["tasks"]["completed"]


async def test_overdue_is_due_in_the_period_and_not_done_by_its_due_time(
    client, auth_headers, db_engine, kyiv
):
    h, db = auth_headers, db_engine
    created = "2026-03-01T10:00:00Z"
    await _task(client, h, db, created, due="2026-03-10T08:00:00Z")  # overdue
    await _task(client, h, db, created, (DONE, "2026-03-10T07:00:00Z"), due="2026-03-10T08:00:00Z")
    late = await _task(  # done after its due time: overdue and completed
        client, h, db, created, (DONE, "2026-03-10T09:00:00Z"), due="2026-03-10T08:00:00Z"
    )
    assert late
    await _task(client, h, db, created, due="2026-03-12T08:00:00Z")  # not due yet
    await _task(client, h, db, created, due="2026-03-08T08:00:00Z")  # due the week before
    # Done on time, reopened later: was not overdue then.
    await _task(
        client,
        h,
        db,
        created,
        (DONE, "2026-03-09T07:00:00Z"),
        (TODO, "2026-03-10T12:00:00Z"),
        due="2026-03-09T08:00:00Z",
    )

    # Done on time, then archived before its due time: finished, not overdue.
    await _task(
        client,
        h,
        db,
        created,
        (DONE, "2026-03-10T07:00:00Z"),
        (ARCHIVED, "2026-03-10T07:30:00Z"),
        due="2026-03-10T08:00:00Z",
    )
    # Put away (archived) before its due time without being done: not overdue.
    await _task(
        client, h, db, created, (ARCHIVED, "2026-03-10T07:30:00Z"), due="2026-03-10T08:00:00Z"
    )

    body = await _period(client, h, period="week")

    assert body["tasks"]["overdue"] == 2
    assert body["tasks"]["completed"] == 4


async def test_completion_rate_is_null_without_created_tasks(client, auth_headers, kyiv):
    body = await _period(client, auth_headers, period="week")
    assert body["tasks"] == {"created": 0, "completed": 0, "completion_rate": None, "overdue": 0}


async def test_weekly_trend_starts_on_mondays_inside_the_range(client, auth_headers, kyiv):
    body = await _period(client, auth_headers, start="2026-01-01", end="2026-02-01")
    starts = [b["start"] for b in body["trend"]]
    # 1 January 2026 is a Thursday: the first bucket is cut at the range start.
    assert starts == ["2026-01-01", "2026-01-05", "2026-01-12", "2026-01-19", "2026-01-26"]


async def test_other_users_data_does_not_count(
    client, auth_headers, other_auth_headers, db_engine, kyiv
):
    other, db = other_auth_headers, db_engine
    await _task(client, other, db, "2026-03-09T10:00:00Z", (DONE, "2026-03-09T11:00:00Z"))
    late = await _task(client, other, db, "2026-03-01T10:00:00Z", due="2026-03-10T08:00:00Z")
    r = await client.post("/api/v1/projects", json={"name": "Theirs"}, headers=other)
    await client.patch(f"/api/v1/tasks/{late}", json={"project_id": r.json()["id"]}, headers=other)
    r = await client.post(
        "/api/v1/schedule",
        json={
            "title": "e",
            "start_time": "2026-03-09T08:00:00Z",
            "end_time": "2026-03-09T09:00:00Z",
            "task_id": late,
        },
        headers=other,
    )
    assert r.status_code == 201, r.text
    habit = (await client.post("/api/v1/habits", json={"name": "Run"}, headers=other)).json()
    await client.post(
        f"/api/v1/habits/{habit['id']}/logs", params={"log_date": "2026-03-09"}, headers=other
    )
    # The other user does see their own figures: the setup is not vacuous.
    theirs = await _period(client, other, period="week")
    assert theirs["tasks"]["completed"] == 1 and theirs["tasks"]["overdue"] == 1

    body = await _period(client, auth_headers, period="week")

    assert body["tasks"] == {"created": 0, "completed": 0, "completion_rate": None, "overdue": 0}
    assert sum(b["created"] + b["completed"] for b in body["trend"]) == 0
    assert body["projects"] == []
    assert body["time_allocation"] == []
    assert body["habits"] == []


# Projects, time and habits


async def _project(client, headers, name):
    r = await client.post("/api/v1/projects", json={"name": name}, headers=headers)
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def _event(client, headers, start, end, task_id=None):
    body = {"title": "e", "start_time": start, "end_time": end, "task_id": task_id}
    r = await client.post("/api/v1/schedule", json=body, headers=headers)
    assert r.status_code == 201, r.text


async def _move_to_project(client, headers, task_id, project_id):
    r = await client.patch(
        f"/api/v1/tasks/{task_id}", json={"project_id": project_id}, headers=headers
    )
    assert r.status_code == 200, r.text


async def test_projects_split_the_task_figures(client, auth_headers, db_engine, kyiv):
    h, db = auth_headers, db_engine
    work = await _project(client, h, "Work")
    await _project(client, h, "Idle")  # nothing in the period: not listed
    in_work = await _task(client, h, db, "2026-03-09T08:00:00Z", (DONE, "2026-03-09T09:00:00Z"))
    await _move_to_project(client, h, in_work, work)
    await _task(client, h, db, "2026-03-09T08:00:00Z")  # no project

    body = await _period(client, h, period="week")

    assert body["projects"] == [
        {"project_id": work, "name": "Work", "created": 1, "completed": 1},
        {"project_id": None, "name": None, "created": 1, "completed": 0},
    ]
    assert sum(p["created"] for p in body["projects"]) == body["tasks"]["created"]
    assert sum(p["completed"] for p in body["projects"]) == body["tasks"]["completed"]


async def test_time_allocation_is_event_minutes_inside_the_period(
    client, auth_headers, db_engine, kyiv
):
    h, db = auth_headers, db_engine
    work = await _project(client, h, "Work")
    task = await _task(client, h, db, "2026-03-01T08:00:00Z")
    await _move_to_project(client, h, task, work)
    await _event(client, h, "2026-03-09T08:00:00Z", "2026-03-09T09:30:00Z", task)  # 90
    # Sunday 23:00 to Monday 01:00 in Kyiv: only the hour inside the week.
    await _event(client, h, "2026-03-08T21:00:00Z", "2026-03-08T23:00:00Z", task)  # 60
    await _event(client, h, "2026-03-10T08:00:00Z", "2026-03-10T08:45:00Z")  # 45, no task
    await _event(client, h, "2026-03-20T08:00:00Z", "2026-03-20T09:00:00Z")  # outside

    body = await _period(client, h, period="week")

    assert body["time_allocation"] == [
        {"project_id": work, "name": "Work", "minutes": 150},
        {"project_id": None, "name": None, "minutes": 45},
    ]


async def test_habits_show_marks_in_the_period_and_streaks(client, auth_headers, kyiv):
    h = auth_headers
    r = await client.post("/api/v1/habits", json={"name": "Read"}, headers=h)
    habit = r.json()["id"]
    for day in ("2026-03-01", "2026-03-09", "2026-03-10", "2026-03-11"):
        r = await client.post(f"/api/v1/habits/{habit}/logs", params={"log_date": day}, headers=h)
        assert r.status_code == 201, r.text

    body = await _period(client, h, period="week")

    assert body["habits"] == [
        {
            "habit_id": habit,
            "name": "Read",
            "marks": 3,
            "current_streak": 3,
            "longest_streak": 3,
            "streak_unit": "day",
        }
    ]


async def test_task_created_after_its_due_time_is_overdue(client, auth_headers, db_engine, kyiv):
    """Logged after the fact: it was not done by its due time (README)."""
    await _task(
        client,
        auth_headers,
        db_engine,
        "2026-03-10T09:00:00Z",
        (DONE, "2026-03-10T09:01:00Z"),
        due="2026-03-10T08:00:00Z",
    )
    body = await _period(client, auth_headers, period="week")
    assert body["tasks"]["overdue"] == 1


async def test_time_allocation_leaves_out_what_rounds_to_zero_minutes(client, auth_headers, kyiv):
    await _event(client, auth_headers, "2026-03-09T08:00:00Z", "2026-03-09T08:00:20Z")
    body = await _period(client, auth_headers, period="week")
    assert body["time_allocation"] == []
