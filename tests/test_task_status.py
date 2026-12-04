"""Task status enum and TaskStatusHistory (issue #5)."""

import pytest
from sqlalchemy import text

TASK = {"title": "Write tests", "due_at": "2030-01-15T12:00:00Z", "priority": 2}


async def _history(db_engine, task_id: int) -> list[tuple]:
    async with db_engine.connect() as conn:
        rows = await conn.execute(
            text(
                "SELECT old_status::text, new_status::text FROM task_status_history "
                "WHERE task_id = :id ORDER BY id"
            ),
            {"id": task_id},
        )
        return [tuple(r) for r in rows]


async def _create(client, headers) -> dict:
    r = await client.post("/api/v1/tasks", json=TASK, headers=headers)
    assert r.status_code == 200, r.text
    return r.json()


async def test_new_task_is_todo_and_has_initial_history(client, auth_headers, db_engine):
    task = await _create(client, auth_headers)
    assert task["status"] == "todo"
    assert "completed" not in task
    assert await _history(db_engine, task["id"]) == [(None, "todo")]


async def test_status_transitions_are_recorded_in_order(client, auth_headers, db_engine):
    task = await _create(client, auth_headers)
    url = f"/api/v1/tasks/{task['id']}"
    for status in ("in_progress", "done", "archived", "todo"):
        r = await client.patch(url, json={"status": status}, headers=auth_headers)
        assert r.status_code == 200, r.text
        assert r.json()["status"] == status
    assert await _history(db_engine, task["id"]) == [
        (None, "todo"),
        ("todo", "in_progress"),
        ("in_progress", "done"),
        ("done", "archived"),
        ("archived", "todo"),
    ]


async def test_setting_same_status_does_not_add_history(client, auth_headers, db_engine):
    task = await _create(client, auth_headers)
    r = await client.patch(
        f"/api/v1/tasks/{task['id']}", json={"status": "todo"}, headers=auth_headers
    )
    assert r.status_code == 200
    assert await _history(db_engine, task["id"]) == [(None, "todo")]


async def test_patch_without_status_keeps_history_and_status(
    client, auth_headers, db_engine
):
    task = await _create(client, auth_headers)
    r = await client.patch(
        f"/api/v1/tasks/{task['id']}", json={"title": "New"}, headers=auth_headers
    )
    assert r.json()["status"] == "todo"
    assert await _history(db_engine, task["id"]) == [(None, "todo")]


@pytest.mark.parametrize("bad", ["finished", "", None, True])
async def test_invalid_status_is_rejected(client, auth_headers, db_engine, bad):
    task = await _create(client, auth_headers)
    r = await client.patch(
        f"/api/v1/tasks/{task['id']}", json={"status": bad}, headers=auth_headers
    )
    assert r.status_code == 422
    assert await _history(db_engine, task["id"]) == [(None, "todo")]


async def test_completed_field_is_no_longer_accepted(client, auth_headers):
    task = await _create(client, auth_headers)
    r = await client.patch(
        f"/api/v1/tasks/{task['id']}", json={"completed": True}, headers=auth_headers
    )
    # Unknown fields are ignored by the schema, so nothing changes.
    assert r.status_code == 200
    assert r.json()["status"] == "todo"


async def test_deleting_task_removes_its_history(client, auth_headers, db_engine):
    task = await _create(client, auth_headers)
    await client.delete(f"/api/v1/tasks/{task['id']}", headers=auth_headers)
    assert await _history(db_engine, task["id"]) == []


async def test_stats_count_done_tasks_as_completed(client, auth_headers):
    first = await _create(client, auth_headers)
    await _create(client, auth_headers)
    await client.patch(
        f"/api/v1/tasks/{first['id']}", json={"status": "done"}, headers=auth_headers
    )
    body = (await client.get("/api/v1/stats/overview", headers=auth_headers)).json()
    assert body["tasks_completed"] == 1
    assert body["tasks_pending"] == 1


# --- PATCH /tasks/{id}/status (issue #9) -----------------------------------


def _status_url(task_id: int) -> str:
    return f"/api/v1/tasks/{task_id}/status"


async def test_status_endpoint_changes_status_and_records_history(
    client, auth_headers, db_engine
):
    task = await _create(client, auth_headers)
    r = await client.patch(
        _status_url(task["id"]), json={"status": "done"}, headers=auth_headers
    )
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["status"] == "done"
    assert body["completed_at"] is not None
    # A column change on its own keeps the card's position.
    assert body["position"] == task["position"]
    assert await _history(db_engine, task["id"]) == [(None, "todo"), ("todo", "done")]


async def test_status_endpoint_same_status_writes_no_history(
    client, auth_headers, db_engine
):
    task = await _create(client, auth_headers)
    r = await client.patch(
        _status_url(task["id"]), json={"status": "todo"}, headers=auth_headers
    )
    assert r.status_code == 200, r.text
    assert r.json()["status"] == "todo"
    assert await _history(db_engine, task["id"]) == [(None, "todo")]


@pytest.mark.parametrize("body", [{}, {"status": None}, {"status": "blocked"}])
async def test_status_endpoint_rejects_invalid_body(client, auth_headers, body):
    task = await _create(client, auth_headers)
    r = await client.patch(_status_url(task["id"]), json=body, headers=auth_headers)
    assert r.status_code == 422, r.text
    assert r.json()["error"]["code"] == "validation_error"
