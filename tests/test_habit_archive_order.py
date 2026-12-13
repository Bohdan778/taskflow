"""Archiving habits and changing their order (#263, Week tab)."""

from datetime import UTC, datetime

import pytest
from sqlalchemy import text

from tests.habit_helpers import freeze_clock, mark
from tests.locks import run_after_commit_of

URL = "/api/v1/habits"


async def _create(client, headers, name: str) -> dict:
    r = await client.post(URL, json={"name": name}, headers=headers)
    assert r.status_code == 201, r.text
    return r.json()


async def _names(client, headers, **params) -> list[str]:
    r = await client.get(URL, params=params, headers=headers)
    assert r.status_code == 200, r.text
    return [h["name"] for h in r.json()]


async def _archive(client, headers, habit_id: int, archived: bool = True):
    return await client.patch(f"{URL}/{habit_id}", json={"archived": archived}, headers=headers)


async def _order(client, headers, ids: list[int]):
    return await client.put(f"{URL}/order", json={"ids": ids}, headers=headers)


async def test_an_archived_habit_leaves_the_list_for_the_archive(client, auth_headers):
    read = await _create(client, auth_headers, "Read")
    await _create(client, auth_headers, "Run")

    r = await _archive(client, auth_headers, read["id"])

    assert r.status_code == 200, r.text
    assert r.json()["archived_at"] is not None
    assert await _names(client, auth_headers) == ["Run"]
    assert await _names(client, auth_headers, archived="true") == ["Read"]
    assert await _names(client, auth_headers, archived="false") == ["Run"]


async def test_archiving_again_keeps_the_time_it_was_archived(client, auth_headers):
    read = await _create(client, auth_headers, "Read")
    first = (await _archive(client, auth_headers, read["id"])).json()["archived_at"]

    r = await _archive(client, auth_headers, read["id"])

    assert r.json()["archived_at"] == first


async def test_a_restored_habit_comes_back_last(client, auth_headers):
    read = await _create(client, auth_headers, "Read")
    await _create(client, auth_headers, "Run")
    await _archive(client, auth_headers, read["id"])

    r = await _archive(client, auth_headers, read["id"], archived=False)

    assert r.status_code == 200, r.text
    assert r.json()["archived_at"] is None
    assert await _names(client, auth_headers) == ["Run", "Read"]
    assert await _names(client, auth_headers, archived="true") == []


async def test_archived_cannot_be_null(client, auth_headers):
    read = await _create(client, auth_headers, "Read")

    r = await client.patch(f"{URL}/{read['id']}", json={"archived": None}, headers=auth_headers)

    assert r.status_code == 422


async def test_an_archived_habit_keeps_its_marks(client, auth_headers):
    read = await _create(client, auth_headers, "Read")
    assert (await mark(client, auth_headers, read["id"])).status_code == 201

    await _archive(client, auth_headers, read["id"])
    await _archive(client, auth_headers, read["id"], archived=False)

    (habit,) = (await client.get(URL, headers=auth_headers)).json()
    assert len(habit["logs"]) == 1


async def test_order_puts_the_habits_in_the_order_given(client, auth_headers):
    a, b, c = [await _create(client, auth_headers, name) for name in ("A", "B", "C")]

    r = await _order(client, auth_headers, [c["id"], a["id"], b["id"]])

    assert r.status_code == 204, r.text
    listed = (await client.get(URL, headers=auth_headers)).json()
    assert [h["name"] for h in listed] == ["C", "A", "B"]
    assert [h["sort_order"] for h in listed] == [1, 2, 3]


async def test_order_leaves_archived_habits_after_the_others(client, auth_headers):
    a, b, c = [await _create(client, auth_headers, name) for name in ("A", "B", "C")]
    await _archive(client, auth_headers, a["id"])

    r = await _order(client, auth_headers, [c["id"], b["id"]])

    assert r.status_code == 204, r.text
    await _archive(client, auth_headers, a["id"], archived=False)
    assert await _names(client, auth_headers) == ["C", "B", "A"]


@pytest.mark.parametrize("case", ["missing", "archived", "unknown", "other_user"])
async def test_order_must_list_exactly_the_habits_in_the_list(
    client, auth_headers, other_auth_headers, case
):
    a = await _create(client, auth_headers, "A")
    b = await _create(client, auth_headers, "B")
    ids = {
        "missing": [a["id"]],
        "archived": [a["id"], b["id"]],
        "unknown": [a["id"], b["id"], 999_999],
        "other_user": [a["id"], b["id"], (await _create(client, other_auth_headers, "X"))["id"]],
    }[case]
    if case == "archived":
        await _archive(client, auth_headers, b["id"])

    r = await _order(client, auth_headers, ids)

    assert r.status_code == 409, r.text
    assert r.json()["error"]["code"] == "habit_order_stale"
    assert await _names(client, auth_headers) == (["A"] if case == "archived" else ["A", "B"])


async def test_order_with_a_habit_twice_is_422(client, auth_headers):
    a = await _create(client, auth_headers, "A")

    r = await _order(client, auth_headers, [a["id"], a["id"]])

    assert r.status_code == 422


async def test_order_waits_for_another_change_of_the_list(client, user, db_engine):
    """Reordering locks the user's habit list, as creating does: a habit
    created at the same time is not left out of the numbering."""
    headers = user["headers"]
    a = await _create(client, headers, "A")
    async with db_engine.connect() as conn:
        await conn.execute(
            text("SELECT id FROM users WHERE id = :id FOR NO KEY UPDATE"), {"id": user["id"]}
        )
        r = await run_after_commit_of(conn, _order(client, headers, [a["id"]]))
    assert r.status_code == 204, r.text


async def test_restore_waits_for_another_change_of_the_list(client, user, db_engine):
    """Restoring takes the list's lock too: a habit created at the same time
    and the restored one cannot both take the last place."""
    headers = user["headers"]
    a = await _create(client, headers, "A")
    await _archive(client, headers, a["id"])
    async with db_engine.connect() as conn:
        await conn.execute(
            text("SELECT id FROM users WHERE id = :id FOR NO KEY UPDATE"), {"id": user["id"]}
        )
        r = await run_after_commit_of(conn, _archive(client, headers, a["id"], False))
    assert r.status_code == 200, r.text
    assert r.json()["archived_at"] is None


async def test_analytics_overview_counts_only_habits_in_the_list(client, auth_headers, monkeypatch):
    freeze_clock(monkeypatch, datetime(2026, 3, 11, 12, tzinfo=UTC))
    read = await _create(client, auth_headers, "Read")
    run = await _create(client, auth_headers, "Run")
    for day in ("2026-03-09", "2026-03-10", "2026-03-11"):
        await mark(client, auth_headers, read["id"], day)
    await mark(client, auth_headers, run["id"], "2026-03-11")

    await _archive(client, auth_headers, read["id"])

    body = (await client.get("/api/v1/analytics/overview", headers=auth_headers)).json()
    assert body["habits_total"] == 1
    assert body["best_current_streak"] == 1


async def test_analytics_period_keeps_archived_habits_marked_in_it(
    client, auth_headers, monkeypatch
):
    freeze_clock(monkeypatch, datetime(2026, 3, 11, 12, tzinfo=UTC))
    read = await _create(client, auth_headers, "Read")
    idle = await _create(client, auth_headers, "Idle")
    await _create(client, auth_headers, "Run")
    await mark(client, auth_headers, read["id"], "2026-03-10")
    await _archive(client, auth_headers, read["id"])
    await _archive(client, auth_headers, idle["id"])

    r = await client.get(
        "/api/v1/analytics/period",
        params={"period": "week", "date": "2026-03-11"},
        headers=auth_headers,
    )

    assert r.status_code == 200, r.text
    assert sorted(h["name"] for h in r.json()["habits"]) == ["Read", "Run"]
