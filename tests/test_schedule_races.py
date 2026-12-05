"""An event, or the task it links to, deleted by another request while a
request on the event is in flight (#81).

Such a request must answer as if it ran entirely before or entirely after the
other one (its change, or 404), never 500."""

import pytest
from sqlalchemy import text

from tests.locks import delete_all_after_commit, run_after_commit_of

URL = "/api/v1/schedule"
TASKS = "/api/v1/tasks"
SLOT = {"start_time": "2030-01-15T10:00:00Z", "end_time": "2030-01-15T11:00:00Z"}


async def _event(client, headers, **extra) -> dict:
    r = await client.post(URL, json={"title": "e", **SLOT, **extra}, headers=headers)
    assert r.status_code == 201, r.text
    return r.json()


async def _task(client, headers) -> dict:
    r = await client.post(TASKS, json={"title": "t"}, headers=headers)
    assert r.status_code == 200, r.text
    return r.json()


@pytest.mark.parametrize("method", ["PATCH", "DELETE"])
async def test_request_waits_for_a_delete_of_the_event_and_answers_404(
    client, auth_headers, db_engine, method
):
    """The DELETE has removed the row but not committed when the request
    starts. PATCH used to read the old row and fail with 500 when its UPDATE
    changed nothing; a second DELETE answered 204 for a row it did not
    delete."""
    e = await _event(client, auth_headers)
    body = {"title": "renamed"} if method == "PATCH" else None
    async with db_engine.connect() as conn:
        await conn.execute(text("DELETE FROM schedule_events WHERE id = :id"), {"id": e["id"]})
        r = await run_after_commit_of(
            conn, client.request(method, f"{URL}/{e['id']}", json=body, headers=auth_headers)
        )
    assert r.status_code == 404, r.text
    assert r.json()["error"]["message"] == "Event not found"


async def test_create_answers_with_the_event_even_if_deleted_right_after_commit(
    client, auth_headers, monkeypatch, db_engine
):
    delete_all_after_commit(monkeypatch, db_engine, "schedule_events")
    r = await client.post(URL, json={"title": "new", **SLOT}, headers=auth_headers)
    assert r.status_code == 201, r.text
    assert r.json()["title"] == "new"


async def test_patch_answers_with_the_event_even_if_deleted_right_after_commit(
    client, auth_headers, monkeypatch, db_engine
):
    e = await _event(client, auth_headers)
    delete_all_after_commit(monkeypatch, db_engine, "schedule_events")

    r = await client.patch(f"{URL}/{e['id']}", json={"title": "renamed"}, headers=auth_headers)

    assert r.status_code == 200, r.text
    assert r.json()["title"] == "renamed"
    assert (await client.get(f"{URL}/{e['id']}", headers=auth_headers)).status_code == 404


@pytest.mark.parametrize("how", ["create", "patch"])
async def test_link_to_a_task_being_deleted_is_404(client, auth_headers, db_engine, how):
    """The task passed the ownership check, then its DELETE committed before
    the event was written: the foreign key check failed with 500."""
    t = await _task(client, auth_headers)
    if how == "create":
        request = client.post(
            URL, json={"title": "e", **SLOT, "task_id": t["id"]}, headers=auth_headers
        )
    else:
        e = await _event(client, auth_headers)
        request = client.patch(f"{URL}/{e['id']}", json={"task_id": t["id"]}, headers=auth_headers)
    async with db_engine.connect() as conn:
        await conn.execute(text("DELETE FROM tasks WHERE id = :id"), {"id": t["id"]})
        r = await run_after_commit_of(conn, request)
    assert r.status_code == 404, r.text
    assert r.json()["error"]["message"] == "Task not found"
    events = (await client.get(URL, headers=auth_headers)).json()
    assert all(ev["task_id"] is None for ev in events), events
