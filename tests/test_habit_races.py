"""A habit deleted by another request while a request on it is in flight (#81).

Such a request must answer as if it ran entirely before or entirely after the
other one (its change, or 404), never 500 or a misleading 409."""

import asyncio

import pytest
from sqlalchemy import text

from tests.locks import blocked_by, delete_all_after_commit, run_after_commit_of

URL = "/api/v1/habits"


async def _habit(client, headers) -> dict:
    r = await client.post(URL, json={"name": "Read"}, headers=headers)
    assert r.status_code == 201, r.text
    return r.json()


async def test_create_answers_with_the_habit_even_if_deleted_right_after_commit(
    client, auth_headers, monkeypatch, db_engine
):
    delete_all_after_commit(monkeypatch, db_engine, "habits")
    r = await client.post(URL, json={"name": "new"}, headers=auth_headers)
    assert r.status_code == 201, r.text
    assert r.json()["name"] == "new"


async def test_log_answers_with_the_mark_even_if_deleted_right_after_commit(
    client, auth_headers, monkeypatch, db_engine
):
    h = await _habit(client, auth_headers)
    delete_all_after_commit(monkeypatch, db_engine, "habit_logs")
    r = await client.post(
        f"{URL}/{h['id']}/logs", params={"log_date": "2026-01-05"}, headers=auth_headers
    )
    assert r.status_code == 201, r.text
    assert r.json()["log_date"] == "2026-01-05"


async def test_mark_of_a_day_being_marked_by_another_request_is_409(
    client, auth_headers, db_engine
):
    """The other request's mark is not committed when this one starts: this
    one waits on the unique index and, once that commits, answers 409: a
    habit with target 1 has its mark already (#263).

    Not a regression test: the code before #81 answered 409 too, from the
    commit. The mark is one INSERT … ON CONFLICT now, which waits for the
    other mark and finds the day at its target."""
    h = await _habit(client, auth_headers)
    request = client.post(
        f"{URL}/{h['id']}/logs", params={"log_date": "2026-01-05"}, headers=auth_headers
    )
    async with db_engine.connect() as conn:
        await conn.execute(
            text("INSERT INTO habit_logs (habit_id, log_date) VALUES (:id, '2026-01-05')"),
            {"id": h["id"]},
        )
        r = await run_after_commit_of(conn, request)
    assert r.status_code == 409, r.text
    assert r.json()["error"]["message"] == "Already logged for this date"


@pytest.mark.parametrize("method", ["POST logs", "DELETE logs", "DELETE", "PATCH"])
async def test_request_waits_for_a_delete_of_the_habit_and_answers_404(
    client, auth_headers, db_engine, method
):
    """The DELETE has removed the row but not committed when the request
    starts. A mark used to fail its foreign key check and answer 409
    "Already logged"; a second DELETE failed with 500. Cancelling a mark
    must wait too, not answer "Mark not found" for a habit being deleted."""
    h = await _habit(client, auth_headers)
    params = {"log_date": "2026-01-05"}
    if method == "DELETE":
        request = client.delete(f"{URL}/{h['id']}", headers=auth_headers)
    elif method == "PATCH":
        request = client.patch(f"{URL}/{h['id']}", json={"name": "x"}, headers=auth_headers)
    elif method == "DELETE logs":
        request = client.delete(f"{URL}/{h['id']}/logs", params=params, headers=auth_headers)
    else:
        request = client.post(f"{URL}/{h['id']}/logs", params=params, headers=auth_headers)
    async with db_engine.connect() as conn:
        await conn.execute(text("DELETE FROM habits WHERE id = :id"), {"id": h["id"]})
        r = await run_after_commit_of(conn, request)
    assert r.status_code == 404, r.text
    # The frontend tells a deleted habit from an unmarked day by the code.
    assert r.json()["error"] == {
        "code": "habit_not_found",
        "message": "Habit not found",
        "details": None,
    }


async def test_edit_does_not_wait_for_a_mark_in_progress(client, auth_headers, db_engine):
    """A mark holds FOR KEY SHARE on its habit until it commits. PATCH takes
    FOR NO KEY UPDATE, the lock its UPDATE takes anyway, which does not
    conflict with it: editing a habit never waits for its marks, nor they
    for it (#263). FOR UPDATE would make it wait."""
    h = await _habit(client, auth_headers)
    async with db_engine.connect() as conn:
        await conn.execute(
            text("SELECT id FROM habits WHERE id = :id FOR KEY SHARE"), {"id": h["id"]}
        )
        edit = asyncio.ensure_future(
            client.patch(f"{URL}/{h['id']}", json={"name": "Read more"}, headers=auth_headers)
        )
        try:
            assert not await blocked_by(conn, until_done=edit), "the edit waited for the mark"
            r = await asyncio.wait_for(edit, timeout=10)
        finally:
            if not edit.done():
                edit.cancel()
        await conn.rollback()
    assert r.status_code == 200, r.text
    assert r.json()["name"] == "Read more"


async def test_habits_created_at_once_get_their_own_places(client, user, db_engine):
    """A new habit goes last: max(sort_order) + 1. Creating one locks the
    user's habit list, so a create waits for another in progress and goes
    after it instead of taking the same place (#263)."""
    async with db_engine.connect() as conn:
        await conn.execute(
            text("SELECT id FROM users WHERE id = :id FOR NO KEY UPDATE"), {"id": user["id"]}
        )
        await conn.execute(
            text(
                "INSERT INTO habits (user_id, name, sort_order, frequency_type, time_of_day) "
                "VALUES (:id, 'First', 1, 'daily', 'anytime')"
            ),
            {"id": user["id"]},
        )
        r = await run_after_commit_of(
            conn, client.post(URL, json={"name": "Second"}, headers=user["headers"])
        )
    assert r.status_code == 201, r.text
    assert r.json()["sort_order"] == 2
