"""Caps on how many tasks, schedule events and habits one user may have (#329).

The caps come from Settings; the tests set them low. Archived tasks and
habits count, another user's do not, and two creates at once cannot both
pass the check."""

import asyncio
from datetime import UTC, datetime, timedelta

import pytest
from sqlalchemy.ext.asyncio import async_sessionmaker

from app.core.config import settings
from app.modules.telegram import bot

TASKS = "/api/v1/tasks"
EVENTS = "/api/v1/schedule"
HABITS = "/api/v1/habits"
START = datetime(2030, 1, 7, 9, tzinfo=UTC)


def _event(n: int) -> dict:
    start = START + timedelta(hours=n)
    return {
        "title": f"e{n}",
        "start_time": start.isoformat(),
        "end_time": (start + timedelta(minutes=30)).isoformat(),
    }


async def _post(client, headers, url, body):
    return await client.post(url, json=body, headers=headers)


# --- tasks --------------------------------------------------------------------


async def test_task_over_the_cap_is_409(client, auth_headers, monkeypatch):
    monkeypatch.setattr(settings, "TASKS_MAX_PER_USER", 2)
    for title in ("a", "b"):
        assert (await _post(client, auth_headers, TASKS, {"title": title})).status_code == 200

    r = await _post(client, auth_headers, TASKS, {"title": "c"})

    assert r.status_code == 409, r.text
    error = r.json()["error"]
    assert error["code"] == "tasks_limit"
    assert "at most 2 tasks" in error["message"]
    assert r.headers["content-type"].startswith("application/json")
    assert len((await client.get(TASKS, headers=auth_headers)).json()) == 2


async def test_task_with_a_position_counts_too(client, auth_headers, monkeypatch):
    monkeypatch.setattr(settings, "TASKS_MAX_PER_USER", 1)
    await _post(client, auth_headers, TASKS, {"title": "a", "position": 5})

    r = await _post(client, auth_headers, TASKS, {"title": "b", "position": 10})

    assert r.status_code == 409, r.text


async def test_archived_tasks_count_toward_the_cap(client, auth_headers, monkeypatch):
    monkeypatch.setattr(settings, "TASKS_MAX_PER_USER", 1)
    task = (await _post(client, auth_headers, TASKS, {"title": "a"})).json()
    r = await client.patch(
        f"{TASKS}/{task['id']}/status", json={"status": "archived"}, headers=auth_headers
    )
    assert r.status_code == 200, r.text

    assert (await _post(client, auth_headers, TASKS, {"title": "b"})).status_code == 409


async def test_deleting_a_task_makes_room(client, auth_headers, monkeypatch):
    monkeypatch.setattr(settings, "TASKS_MAX_PER_USER", 1)
    task = (await _post(client, auth_headers, TASKS, {"title": "a"})).json()
    assert (await client.delete(f"{TASKS}/{task['id']}", headers=auth_headers)).status_code == 204

    assert (await _post(client, auth_headers, TASKS, {"title": "b"})).status_code == 200


async def test_another_users_tasks_do_not_count(
    client, auth_headers, other_auth_headers, monkeypatch
):
    monkeypatch.setattr(settings, "TASKS_MAX_PER_USER", 1)
    await _post(client, other_auth_headers, TASKS, {"title": "theirs"})

    assert (await _post(client, auth_headers, TASKS, {"title": "mine"})).status_code == 200


async def test_two_tasks_at_once_cannot_both_pass_the_cap(client, auth_headers, monkeypatch):
    monkeypatch.setattr(settings, "TASKS_MAX_PER_USER", 1)

    answers = await asyncio.gather(
        *(_post(client, auth_headers, TASKS, {"title": f"t{i}"}) for i in range(4))
    )

    assert sorted(r.status_code for r in answers) == [200, 409, 409, 409]


async def test_bot_add_over_the_cap_says_the_list_is_full(db_engine, user, monkeypatch):
    """/add answers its "no room" reply, as for a full list end: the cap is
    a kind of NoRoomAtEnd, so the bot's code needs no change."""
    monkeypatch.setattr(settings, "TASKS_MAX_PER_USER", 1)
    sessions = async_sessionmaker(db_engine, expire_on_commit=False)
    async with sessions() as session:
        await bot.add_reply(session, user["id"], "first")
        await session.commit()
    async with sessions() as session:
        reply = await bot.add_reply(session, user["id"], "second")

    assert reply.text == bot.LIST_FULL


# --- events -------------------------------------------------------------------


async def test_event_over_the_cap_is_409(client, auth_headers, monkeypatch):
    monkeypatch.setattr(settings, "EVENTS_MAX_PER_USER", 2)
    for n in range(2):
        assert (await _post(client, auth_headers, EVENTS, _event(n))).status_code == 201

    r = await _post(client, auth_headers, EVENTS, _event(5))

    assert r.status_code == 409, r.text
    error = r.json()["error"]
    assert error["code"] == "events_limit"
    assert "at most 2 events" in error["message"]


async def test_another_users_events_do_not_count(
    client, auth_headers, other_auth_headers, monkeypatch
):
    monkeypatch.setattr(settings, "EVENTS_MAX_PER_USER", 1)
    await _post(client, other_auth_headers, EVENTS, _event(0))

    assert (await _post(client, auth_headers, EVENTS, _event(0))).status_code == 201


async def test_editing_an_event_at_the_cap_still_works(client, auth_headers, monkeypatch):
    monkeypatch.setattr(settings, "EVENTS_MAX_PER_USER", 1)
    event = (await _post(client, auth_headers, EVENTS, _event(0))).json()

    r = await client.patch(f"{EVENTS}/{event['id']}", json={"title": "x"}, headers=auth_headers)

    assert r.status_code == 200, r.text


async def test_two_events_at_once_cannot_both_pass_the_cap(client, auth_headers, monkeypatch):
    monkeypatch.setattr(settings, "EVENTS_MAX_PER_USER", 1)

    answers = await asyncio.gather(
        *(_post(client, auth_headers, EVENTS, _event(n)) for n in range(4))
    )

    assert sorted(r.status_code for r in answers) == [201, 409, 409, 409]


# --- habits -------------------------------------------------------------------


async def test_habit_over_the_cap_is_409(client, auth_headers, monkeypatch):
    monkeypatch.setattr(settings, "HABITS_MAX_PER_USER", 1)
    habit = (await _post(client, auth_headers, HABITS, {"name": "a"})).json()
    # Archived habits count: they keep their marks and come back on restore.
    r = await client.patch(f"{HABITS}/{habit['id']}", json={"archived": True}, headers=auth_headers)
    assert r.status_code == 200, r.text

    r = await _post(client, auth_headers, HABITS, {"name": "b"})

    assert r.status_code == 409, r.text
    error = r.json()["error"]
    assert error["code"] == "habits_limit"
    assert "at most 1 habits" in error["message"]


async def test_another_users_habits_do_not_count(
    client, auth_headers, other_auth_headers, monkeypatch
):
    monkeypatch.setattr(settings, "HABITS_MAX_PER_USER", 1)
    await _post(client, other_auth_headers, HABITS, {"name": "theirs"})

    assert (await _post(client, auth_headers, HABITS, {"name": "mine"})).status_code == 201


async def test_two_habits_at_once_cannot_both_pass_the_cap(client, auth_headers, monkeypatch):
    monkeypatch.setattr(settings, "HABITS_MAX_PER_USER", 1)

    answers = await asyncio.gather(
        *(_post(client, auth_headers, HABITS, {"name": f"h{i}"}) for i in range(4))
    )

    assert sorted(r.status_code for r in answers) == [201, 409, 409, 409]


@pytest.mark.parametrize(
    "name, default", [("TASKS_MAX_PER_USER", 10_000), ("EVENTS_MAX_PER_USER", 10_000)]
)
def test_default_caps(name, default):
    from app.core.config import Settings

    assert Settings.model_fields[name].default == default
