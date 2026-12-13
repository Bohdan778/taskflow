"""Quantity habits (#263): a habit's target is the marks a day needs, each
POST /logs adds 1 to the day's count and DELETE takes 1 back; the day is
done, for streaks, the day's progress, /stats and analytics, once its count
reaches the target. The clock is fixed at Wednesday 11 March 2026 in Kyiv."""

import asyncio
from datetime import UTC, datetime

import pytest
from sqlalchemy import text

from app.modules.analytics import service as analytics_service
from app.modules.users import service as user_service
from tests.habit_helpers import freeze_clock, mark, set_timezone
from tests.locks import run_after_commit_of

URL = "/api/v1/habits"
# 00:30 on Wednesday 11 March in Kyiv, still Tuesday in UTC.
NOW = datetime(2026, 3, 10, 22, 30, tzinfo=UTC)
TODAY = "2026-03-11"


@pytest.fixture(autouse=True)
async def kyiv(monkeypatch, client, auth_headers):
    freeze_clock(monkeypatch, NOW)
    # Analytics reads the clock for the period it counts.
    monkeypatch.setattr(analytics_service, "datetime", user_service.datetime)
    await set_timezone(client, auth_headers, "Europe/Kyiv")


async def _habit(client, headers, **fields) -> dict:
    r = await client.post(URL, json={"name": "Water", **fields}, headers=headers)
    assert r.status_code == 201, r.text
    return r.json()


async def _unmark(client, headers, habit_id: int, day: str = TODAY):
    return await client.delete(f"{URL}/{habit_id}/logs", params={"log_date": day}, headers=headers)


async def _listed(client, headers, day: str | None = None) -> dict:
    params = {"date": day} if day else None
    r = await client.get(URL, params=params, headers=headers)
    assert r.status_code == 200, r.text
    [habit] = r.json()
    return habit


async def _marked(client, headers, habit_id: int, day: str, times: int) -> None:
    for _ in range(times):
        r = await mark(client, headers, habit_id, day)
        assert r.status_code == 201, r.text


async def test_a_habit_needs_one_mark_a_day_by_default(client, auth_headers):
    habit = await _habit(client, auth_headers)

    assert habit["target"] == 1
    assert (await _listed(client, auth_headers))["target"] == 1


async def test_target_is_set_on_create_and_by_patch(client, auth_headers):
    habit = await _habit(client, auth_headers, target=8)
    assert habit["target"] == 8

    r = await client.patch(f"{URL}/{habit['id']}", json={"target": 3}, headers=auth_headers)

    assert r.status_code == 200, r.text
    assert r.json()["target"] == 3


@pytest.mark.parametrize("target", [0, 101, None])
async def test_a_target_outside_1_to_100_is_422(client, auth_headers, target):
    r = await client.post(URL, json={"name": "Water", "target": target}, headers=auth_headers)
    assert r.status_code == 422, r.text

    habit = await _habit(client, auth_headers)
    r = await client.patch(f"{URL}/{habit['id']}", json={"target": target}, headers=auth_headers)
    assert r.status_code == 422, r.text


async def test_each_mark_adds_one_up_to_the_target(client, auth_headers):
    habit = await _habit(client, auth_headers, target=3)

    counts = []
    for _ in range(3):
        r = await mark(client, auth_headers, habit["id"])
        assert r.status_code == 201, r.text
        counts.append(r.json()["count"])
    fourth = await mark(client, auth_headers, habit["id"])

    assert counts == [1, 2, 3]
    assert fourth.status_code == 409, fourth.text
    listed = await _listed(client, auth_headers)
    assert [(log["log_date"], log["count"]) for log in listed["logs"]] == [(TODAY, 3)]


async def test_the_day_is_done_once_its_count_reaches_the_target(client, auth_headers):
    habit = await _habit(client, auth_headers, target=3)
    await _marked(client, auth_headers, habit["id"], TODAY, 2)

    before = (await _listed(client, auth_headers))["day"]
    await mark(client, auth_headers, habit["id"])
    after = (await _listed(client, auth_headers))["day"]

    assert (before["count"], before["done"], before["week_done"]) == (2, False, 0)
    assert (after["count"], after["done"], after["week_done"]) == (3, True, 1)


async def test_unmark_takes_one_back_and_the_last_one_removes_the_day(client, auth_headers):
    habit = await _habit(client, auth_headers, target=3)
    await _marked(client, auth_headers, habit["id"], TODAY, 2)

    first = await _unmark(client, auth_headers, habit["id"])
    after_first = await _listed(client, auth_headers)
    second = await _unmark(client, auth_headers, habit["id"])
    third = await _unmark(client, auth_headers, habit["id"])

    assert first.status_code == 204, first.text
    assert [log["count"] for log in after_first["logs"]] == [1]
    assert second.status_code == 204, second.text
    assert (await _listed(client, auth_headers))["logs"] == []
    assert third.status_code == 404, third.text
    assert third.json()["error"]["code"] == "mark_not_found"


async def test_streaks_and_stats_count_only_days_that_reach_the_target(client, auth_headers):
    habit = await _habit(client, auth_headers, target=2)
    # Monday and Wednesday done, Tuesday one mark short.
    await _marked(client, auth_headers, habit["id"], "2026-03-09", 2)
    await _marked(client, auth_headers, habit["id"], "2026-03-10", 1)
    await _marked(client, auth_headers, habit["id"], TODAY, 2)

    listed = await _listed(client, auth_headers)
    stats = (await client.get(f"{URL}/{habit['id']}/stats", headers=auth_headers)).json()

    assert (listed["current_streak"], listed["longest_streak"]) == (1, 1)
    assert (stats["current_streak"], stats["longest_streak"]) == (1, 1)
    assert (stats["total_logs"], stats["done_today"]) == (2, True)


async def test_a_new_target_recounts_the_days_already_marked(client, auth_headers):
    habit = await _habit(client, auth_headers, target=2)
    await _marked(client, auth_headers, habit["id"], "2026-03-09", 2)
    await _marked(client, auth_headers, habit["id"], "2026-03-10", 1)
    await _marked(client, auth_headers, habit["id"], TODAY, 1)

    await client.patch(f"{URL}/{habit['id']}", json={"target": 1}, headers=auth_headers)
    lowered = await _listed(client, auth_headers)
    await client.patch(f"{URL}/{habit['id']}", json={"target": 3}, headers=auth_headers)
    raised = await _listed(client, auth_headers)

    assert (lowered["current_streak"], lowered["day"]["done"]) == (3, True)
    assert (raised["current_streak"], raised["longest_streak"]) == (0, 0)
    assert [log["count"] for log in raised["logs"]] == [2, 1, 1]


async def test_a_day_over_a_lowered_target_takes_no_more_marks(client, auth_headers):
    habit = await _habit(client, auth_headers, target=3)
    await _marked(client, auth_headers, habit["id"], TODAY, 3)
    await client.patch(f"{URL}/{habit['id']}", json={"target": 2}, headers=auth_headers)

    r = await mark(client, auth_headers, habit["id"])

    assert r.status_code == 409, r.text
    assert (await _listed(client, auth_headers))["day"]["count"] == 3


async def test_a_weekly_count_habit_counts_its_days_that_reach_the_target(client, auth_headers):
    habit = await _habit(
        client, auth_headers, target=2, frequency_type="weekly_count", frequency_value=2
    )
    await _marked(client, auth_headers, habit["id"], "2026-03-09", 2)
    await _marked(client, auth_headers, habit["id"], "2026-03-10", 1)

    day = (await _listed(client, auth_headers))["day"]

    assert (day["week_done"], day["week_target"]) == (1, 2)


async def test_analytics_counts_the_days_done_in_the_period(client, auth_headers):
    habit = await _habit(client, auth_headers, target=2)
    await _marked(client, auth_headers, habit["id"], "2026-03-09", 2)
    await _marked(client, auth_headers, habit["id"], "2026-03-10", 1)

    r = await client.get(
        "/api/v1/analytics/period", params={"period": "week"}, headers=auth_headers
    )

    assert r.status_code == 200, r.text
    [figures] = r.json()["habits"]
    # Tuesday, one mark short, broke the streak Monday started.
    assert (figures["marks"], figures["current_streak"], figures["longest_streak"]) == (1, 0, 1)


async def test_an_archived_habit_without_a_day_done_is_not_in_the_period(client, auth_headers):
    habit = await _habit(client, auth_headers, target=2)
    await _marked(client, auth_headers, habit["id"], "2026-03-09", 1)
    await client.patch(f"{URL}/{habit['id']}", json={"archived": True}, headers=auth_headers)

    r = await client.get(
        "/api/v1/analytics/period", params={"period": "week"}, headers=auth_headers
    )

    assert r.json()["habits"] == []


# Two requests at once


async def test_a_mark_made_while_another_is_in_progress_adds_to_it(client, auth_headers, db_engine):
    """The other mark is not committed when this one starts: this one waits
    on the unique index, then adds 1 to the committed count. A read of the
    count before the insert would lose one of the two."""
    habit = await _habit(client, auth_headers, target=3)
    request = mark(client, auth_headers, habit["id"])
    async with db_engine.connect() as conn:
        await conn.execute(
            text("INSERT INTO habit_logs (habit_id, log_date) VALUES (:id, :day)"),
            {"id": habit["id"], "day": datetime.fromisoformat(TODAY).date()},
        )
        r = await run_after_commit_of(conn, request)

    assert r.status_code == 201, r.text
    assert r.json()["count"] == 2


async def test_two_unmarks_at_once_take_back_two(client, auth_headers, db_engine):
    """The other request has taken 2 down to 1, not committed: this one
    waits on the row, reads the 1 and removes the day, rather than leave it
    at 1."""
    habit = await _habit(client, auth_headers, target=3)
    await _marked(client, auth_headers, habit["id"], TODAY, 2)
    request = _unmark(client, auth_headers, habit["id"])
    async with db_engine.connect() as conn:
        await conn.execute(
            text("UPDATE habit_logs SET count = count - 1 WHERE habit_id = :id"),
            {"id": habit["id"]},
        )
        r = await run_after_commit_of(conn, request)

    assert r.status_code == 204, r.text
    assert (await _listed(client, auth_headers))["logs"] == []


async def test_an_unmark_waiting_for_a_mark_takes_back_one(client, auth_headers, db_engine):
    """The other request has taken 1 up to 2, not committed: this one finds
    no count above 1 to take down, waits on the row to delete it and, once
    the 2 is committed, must take one back, not delete the day with both."""
    habit = await _habit(client, auth_headers, target=3)
    await _marked(client, auth_headers, habit["id"], TODAY, 1)
    request = _unmark(client, auth_headers, habit["id"])
    async with db_engine.connect() as conn:
        await conn.execute(
            text("UPDATE habit_logs SET count = count + 1 WHERE habit_id = :id"),
            {"id": habit["id"]},
        )
        r = await run_after_commit_of(conn, request)

    assert r.status_code == 204, r.text
    assert [log["count"] for log in (await _listed(client, auth_headers))["logs"]] == [1]


async def test_marks_sent_together_all_count(client, auth_headers):
    habit = await _habit(client, auth_headers, target=5)

    answers = await asyncio.gather(*(mark(client, auth_headers, habit["id"]) for _ in range(5)))

    assert sorted(r.status_code for r in answers) == [201] * 5
    assert (await _listed(client, auth_headers))["day"]["count"] == 5
