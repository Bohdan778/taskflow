"""The assistant's read tools (#34): what the model may ask, what it gets back
and that it never gets another user's data."""

import json
import logging
from datetime import UTC, datetime

import pytest
from sqlalchemy.ext.asyncio import async_sessionmaker

from app.modules.ai import tools
from app.modules.ai.tools import run_tool, tool_specs

PROJECTS = "/api/v1/projects"
TASKS = "/api/v1/tasks"
EVENTS = "/api/v1/schedule"
SETTINGS = "/api/v1/users/me/settings"


@pytest.fixture
async def session(db_engine):
    async with async_sessionmaker(db_engine, expire_on_commit=False)() as session:
        yield session


async def _made(client, url, headers, **body) -> dict:
    r = await client.post(url, json=body, headers=headers)
    assert r.status_code in (200, 201), r.text
    return r.json()


async def _kyiv(client, headers) -> None:
    r = await client.patch(SETTINGS, json={"timezone": "Europe/Kyiv"}, headers=headers)
    assert r.status_code == 200, r.text


async def _ok(session, user, name, arguments) -> dict:
    result = await run_tool(session, user["id"], name, arguments)
    assert not result.is_error, result.content
    json.dumps(result.content)  # goes to the model as it is
    return result.content


async def _error(session, user, name, arguments) -> str:
    result = await run_tool(session, user["id"], name, arguments)
    assert result.is_error, result.content
    assert set(result.content) == {"error"}
    return result.content["error"]


# --- the registry -----------------------------------------------------------------


def test_specs_are_plain_json_schemas():
    specs = tool_specs()
    assert [spec.name for spec in specs] == list(tools.TOOLS)
    for spec in specs:
        assert spec.description
        assert spec.input_schema["type"] == "object"
        assert spec.input_schema["additionalProperties"] is False
        assert "user_id" not in spec.input_schema["properties"]
        text = json.dumps(spec.input_schema)
        assert "$ref" not in text
        assert '"null"' not in text  # an optional argument is left out instead


async def test_unknown_tool_is_an_error_result(session, user):
    error = await _error(session, user, "delete_everything", {})
    assert "get_projects" in error


@pytest.mark.parametrize("arguments", [None, "x", [1]])
async def test_arguments_that_are_not_an_object_are_an_error_result(session, user, arguments):
    assert "object" in await _error(session, user, "get_projects", arguments)


async def test_unknown_argument_is_an_error_result(session, user, other_user):
    error = await _error(session, user, "get_projects", {"user_id": other_user["id"]})
    assert "user_id" in error


async def test_null_argument_is_not_given(client, session, user):
    await _made(client, PROJECTS, user["headers"], name="Home")
    given_null = await _ok(session, user, "get_projects", {"include_archived": None})
    assert given_null == await _ok(session, user, "get_projects", {})


async def test_log_has_no_content(client, session, user, caplog):
    await _made(client, PROJECTS, user["headers"], name="Secret plans")
    caplog.clear()
    with caplog.at_level(logging.DEBUG, logger="app"):
        await _ok(session, user, "get_projects", {})
        await _error(session, user, "get_projects", {"private words": 1})
        await _error(session, user, "tool with private words", {})
    messages = [r.getMessage() for r in caplog.records if r.name == tools.__name__]
    assert len(messages) == 3
    assert "get_projects" in messages[0] and str(user["id"]) in messages[0]
    assert not any("Secret" in m or "private" in m for m in messages)


# --- get_projects -----------------------------------------------------------------


async def test_get_projects(client, session, user, other_user):
    home = await _made(client, PROJECTS, user["headers"], name="Home", description="Flat")
    old = await _made(client, PROJECTS, user["headers"], name="Old")
    r = await client.patch(
        f"{PROJECTS}/{old['id']}", json={"status": "archived"}, headers=user["headers"]
    )
    assert r.status_code == 200, r.text
    await _made(client, PROJECTS, other_user["headers"], name="Foreign")

    home_item = {"id": home["id"], "name": "Home", "description": "Flat", "status": "active"}
    old_item = {"id": old["id"], "name": "Old", "description": None, "status": "archived"}
    assert await _ok(session, user, "get_projects", {}) == {"more": False, "projects": [home_item]}
    everything = await _ok(session, user, "get_projects", {"include_archived": True})
    assert everything == {"more": False, "projects": [home_item, old_item]}


async def test_get_projects_says_when_there_are_more(client, session, user, monkeypatch):
    monkeypatch.setattr(tools, "PROJECTS_MAX", 2)
    for name in ("A", "B"):
        await _made(client, PROJECTS, user["headers"], name=name)
    assert (await _ok(session, user, "get_projects", {}))["more"] is False
    await _made(client, PROJECTS, user["headers"], name="C")
    result = await _ok(session, user, "get_projects", {})
    assert result["more"] is True
    assert [p["name"] for p in result["projects"]] == ["A", "B"]


# --- get_tasks --------------------------------------------------------------------


async def test_get_tasks_gives_open_tasks_by_deadline(client, session, user):
    h = user["headers"]
    project = await _made(client, PROJECTS, h, name="Home")
    someday = await _made(client, TASKS, h, title="Someday")
    later = await _made(client, TASKS, h, title="Later", due_at="2030-01-16T10:00:00Z")
    soon = await _made(
        client,
        TASKS,
        h,
        title="Soon",
        description="Two words",
        start_at="2030-01-14T08:00:00Z",
        due_at="2030-01-15T10:00:00Z",
        estimated_duration=45,
        priority=1,
        category="Work",
        project_id=project["id"],
    )
    done = await _made(client, TASKS, h, title="Done", due_at="2030-01-13T10:00:00Z")
    r = await client.patch(f"{TASKS}/{done['id']}/status", json={"status": "done"}, headers=h)
    assert r.status_code == 200, r.text

    result = await _ok(session, user, "get_tasks", {})
    assert [t["id"] for t in result["tasks"]] == [soon["id"], later["id"], someday["id"]]
    assert result["total"] == 3
    assert result["timezone"] == "UTC"
    assert result["tasks"][0] == {
        "id": soon["id"],
        "title": "Soon",
        "description": "Two words",
        "status": "todo",
        "priority": 1,
        "category": "Work",
        "project_id": project["id"],
        "start_at": "2030-01-14T08:00:00+00:00",
        "due_at": "2030-01-15T10:00:00+00:00",
        "estimated_minutes": 45,
    }
    assert result["tasks"][2]["due_at"] is None

    async def titles(**arguments):
        return [t["title"] for t in (await _ok(session, user, "get_tasks", arguments))["tasks"]]

    assert await titles(status=["done"]) == ["Done"]
    assert await titles(priority=[1, 2]) == ["Soon"]
    assert await titles(project_id=project["id"]) == ["Soon"]


async def test_get_tasks_days_are_local_and_inclusive(client, session, user):
    h = user["headers"]
    await _kyiv(client, h)
    # Kyiv is UTC+2 in January: the 14th there is from 22:00Z to 22:00Z.
    await _made(client, TASKS, h, title="Day before", due_at="2030-01-13T21:59:00Z")
    await _made(client, TASKS, h, title="First minute", due_at="2030-01-13T22:00:00Z")
    await _made(client, TASKS, h, title="Late", due_at="2030-01-14T21:30:00Z")
    await _made(client, TASKS, h, title="Next day", due_at="2030-01-14T22:00:00Z")
    result = await _ok(
        session, user, "get_tasks", {"due_from": "2030-01-14", "due_to": "2030-01-14"}
    )
    assert [t["title"] for t in result["tasks"]] == ["First minute", "Late"]
    assert result["tasks"][1]["due_at"] == "2030-01-14T23:30:00+02:00"
    assert result["timezone"] == "Europe/Kyiv"


async def test_get_tasks_says_how_many_there_are(client, session, user):
    for title in ("A", "B", "C"):
        await _made(client, TASKS, user["headers"], title=title)
    result = await _ok(session, user, "get_tasks", {"limit": 2})
    assert len(result["tasks"]) == 2
    assert result["total"] == 3
    assert "limit" in await _error(session, user, "get_tasks", {"limit": 51})


async def test_get_tasks_cuts_long_descriptions(client, session, user):
    await _made(client, TASKS, user["headers"], title="Long", description="x" * 5000)
    result = await _ok(session, user, "get_tasks", {})
    assert result["tasks"][0]["description"] == "x" * 200 + "…"


async def test_get_tasks_from_after_to_is_an_error_result(session, user):
    error = await _error(
        session, user, "get_tasks", {"due_from": "2030-01-15", "due_to": "2030-01-14"}
    )
    assert "due_from" in error


async def test_get_tasks_at_the_ends_of_the_calendar(session, user):
    # Local midnights at the ends must still be valid instants.
    for day in ("0001-01-01", "9999-12-31"):
        assert "due_from" in await _error(session, user, "get_tasks", {"due_from": day})
    everything = {"due_from": "0002-01-01", "due_to": "9998-12-31"}
    assert (await _ok(session, user, "get_tasks", everything))["total"] == 0


async def test_get_tasks_of_a_foreign_project_is_empty(client, session, user, other_user):
    h = other_user["headers"]
    foreign = await _made(client, PROJECTS, h, name="Foreign")
    await _made(client, TASKS, h, title="Foreign task", project_id=foreign["id"])
    result = await _ok(session, user, "get_tasks", {"project_id": foreign["id"]})
    assert result == await _ok(session, user, "get_tasks", {"project_id": 999999})
    assert result["tasks"] == []


# --- get_calendar and get_free_time -------------------------------------------------

# 2030-01-14 is a Monday; Kyiv is UTC+2 then.
MONDAY = {"start": "2030-01-14", "end": "2030-01-14"}


async def _event(client, headers, title, start, end, **more) -> dict:
    return await _made(client, EVENTS, headers, title=title, start_time=start, end_time=end, **more)


async def test_get_calendar_gives_local_times(client, session, user, other_user):
    h = user["headers"]
    await _kyiv(client, h)
    task = await _made(client, TASKS, h, title="Report")
    event = await _event(
        client,
        h,
        "Call",
        "2030-01-14T08:00:00Z",
        "2030-01-14T09:00:00Z",
        description="y" * 300,
        task_id=task["id"],
    )
    await _event(
        client, other_user["headers"], "Foreign", "2030-01-14T10:00:00Z", "2030-01-14T11:00:00Z"
    )
    assert await _ok(session, user, "get_calendar", MONDAY) == {
        "timezone": "Europe/Kyiv",
        "total": 1,
        "events": [
            {
                "id": event["id"],
                "title": "Call",
                "description": "y" * 200 + "…",
                "start": "2030-01-14T10:00:00+02:00",
                "end": "2030-01-14T11:00:00+02:00",
                "task_id": task["id"],
            }
        ],
    }


async def test_get_calendar_includes_the_last_day(client, session, user):
    h = user["headers"]
    await _kyiv(client, h)
    await _event(client, h, "Last minutes", "2030-01-15T21:30:00Z", "2030-01-15T22:00:00Z")
    await _event(client, h, "Day after", "2030-01-15T22:00:00Z", "2030-01-15T22:30:00Z")
    result = await _ok(session, user, "get_calendar", {"start": "2030-01-14", "end": "2030-01-15"})
    assert [e["title"] for e in result["events"]] == ["Last minutes"]


async def test_get_calendar_says_how_many_there_are(client, session, user, monkeypatch):
    monkeypatch.setattr(tools, "EVENTS_MAX", 1)
    h = user["headers"]
    await _event(client, h, "First", "2030-01-14T08:00:00Z", "2030-01-14T09:00:00Z")
    await _event(client, h, "Second", "2030-01-14T10:00:00Z", "2030-01-14T11:00:00Z")
    result = await _ok(session, user, "get_calendar", MONDAY)
    assert [e["title"] for e in result["events"]] == ["First"]
    assert result["total"] == 2


async def test_get_free_time_is_working_hours_without_events(client, session, user):
    h = user["headers"]
    await _kyiv(client, h)
    await _event(client, h, "Call", "2030-01-14T08:00:00Z", "2030-01-14T09:00:00Z")
    result = await _ok(session, user, "get_free_time", MONDAY)
    assert result == {
        "timezone": "Europe/Kyiv",
        "working_hours": {
            "start": "09:00",
            "end": "18:00",
            "days": ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday"],
        },
        "more": False,
        "slots": [
            {
                "start": "2030-01-14T09:00:00+02:00",
                "end": "2030-01-14T10:00:00+02:00",
                "minutes": 60,
            },
            {
                "start": "2030-01-14T11:00:00+02:00",
                "end": "2030-01-14T18:00:00+02:00",
                "minutes": 420,
            },
        ],
    }
    long_only = await _ok(session, user, "get_free_time", MONDAY | {"min_minutes": 61})
    assert [slot["minutes"] for slot in long_only["slots"]] == [420]


async def test_get_free_time_never_starts_in_the_past(client, session, user, monkeypatch):
    await _kyiv(client, user["headers"])
    # 12:09:20 in Kyiv: the slot starts at the next whole minute.
    now = datetime(2030, 1, 14, 10, 9, 20, 5, tzinfo=UTC)
    monkeypatch.setattr(tools, "_now", lambda: now)
    result = await _ok(session, user, "get_free_time", MONDAY)
    assert result["slots"] == [
        {"start": "2030-01-14T12:10:00+02:00", "end": "2030-01-14T18:00:00+02:00", "minutes": 350}
    ]


async def test_get_free_time_in_the_past_is_empty(session, user):
    past = {"start": "2020-01-13", "end": "2020-01-17"}
    result = await _ok(session, user, "get_free_time", past)
    assert result["slots"] == []
    assert result["more"] is False


async def test_get_free_time_says_when_there_are_more(session, user, monkeypatch):
    monkeypatch.setattr(tools, "SLOTS_MAX", 2)
    week = {"start": "2030-01-14", "end": "2030-01-18"}
    result = await _ok(session, user, "get_free_time", week)
    assert [slot["start"][:10] for slot in result["slots"]] == ["2030-01-14", "2030-01-15"]
    assert result["more"] is True


async def test_get_free_time_shows_midnight_as_the_end_of_the_day(client, session, user):
    r = await client.patch(
        SETTINGS, json={"work_day_start": "16:00", "work_day_end": "00:00"}, headers=user["headers"]
    )
    assert r.status_code == 200, r.text
    result = await _ok(session, user, "get_free_time", MONDAY)
    assert result["working_hours"]["end"] == "24:00"
    assert [slot["minutes"] for slot in result["slots"]] == [480]


@pytest.mark.parametrize("name", ["get_calendar", "get_free_time"])
async def test_range_over_31_days_is_an_error_result(session, user, name):
    await _ok(session, user, name, {"start": "2030-01-01", "end": "2030-01-31"})
    error = await _error(session, user, name, {"start": "2030-01-01", "end": "2030-02-01"})
    assert "31 days" in error


@pytest.mark.parametrize("name", ["get_calendar", "get_free_time"])
async def test_end_before_start_is_an_error_result(session, user, name):
    error = await _error(session, user, name, {"start": "2030-01-15", "end": "2030-01-14"})
    assert "end" in error
    assert "start" in await _error(session, user, name, {"end": "2030-01-14"})


@pytest.mark.parametrize("name", ["get_calendar", "get_free_time"])
@pytest.mark.parametrize("day", ["0002-01-01", "9998-12-31"])
async def test_range_at_the_ends_of_the_calendar(session, user, name, day):
    await _ok(session, user, name, {"start": day, "end": day})
