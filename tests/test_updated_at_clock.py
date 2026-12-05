"""tasks.updated_at and projects.updated_at come from the database clock (#65).

created_at is set by the database (server_default=now()), so updated_at must
be too: an application server whose clock lags behind the database's must
not move updated_at before created_at, or before the status-history row
written in the same change. Each test lets the app clock lag by decades and
goes through one update path; the response must also carry the stored value
(a server-side onupdate expires the attribute, and a lazy load of it in an
async session would be a 500).

tasks.completed_at comes from the database clock too (#67): it must not fall
before created_at, and it must equal changed_at of the "-> done" history row
written in the same change, on every path that can move a task into done."""

from datetime import UTC, datetime

import pytest
from sqlalchemy import text

import app.modules.projects.models as project_model
import app.modules.tasks.models as task_model
import app.modules.tasks.service as task_service

TASKS = "/api/v1/tasks"
PROJECTS = "/api/v1/projects"


class LaggingClock(datetime):
    @classmethod
    def now(cls, tz=None):
        return datetime(2000, 1, 1, tzinfo=UTC)


@pytest.fixture
def lagging_app_clock(monkeypatch):
    # The tasks service no longer reads the app clock (#67); patching it
    # keeps the tests meaningful should a datetime.now() come back there.
    for module in (task_model, project_model, task_service):
        monkeypatch.setattr(module, "datetime", LaggingClock, raising=False)


async def _row(db_engine, query: str, **params):
    async with db_engine.connect() as conn:
        return (await conn.execute(text(query), params)).one()


async def _task_row(db_engine, task_id: int):
    return await _row(
        db_engine, "SELECT created_at, updated_at FROM tasks WHERE id = :id", id=task_id
    )


async def _create_task(client, headers, title="t") -> dict:
    r = await client.post(TASKS, json={"title": title}, headers=headers)
    assert r.status_code == 200, r.text
    return r.json()


def _assert_from_db_clock(response, row, before: dict) -> None:
    """before is the object as returned before the update. The update runs in
    a later transaction, so a stored updated_at that did not move is a bug
    (created_at alone would let it pass: server_default gives both now())."""
    assert response.status_code == 200, response.text
    assert row.updated_at >= row.created_at
    assert row.updated_at > datetime.fromisoformat(before["updated_at"])
    assert datetime.fromisoformat(response.json()["updated_at"]) == row.updated_at


async def test_task_patch_updated_at_uses_database_clock(
    client, auth_headers, db_engine, lagging_app_clock
):
    task = await _create_task(client, auth_headers)

    r = await client.patch(f"{TASKS}/{task['id']}", json={"title": "new"}, headers=auth_headers)

    _assert_from_db_clock(r, await _task_row(db_engine, task["id"]), task)


async def test_task_status_updated_at_not_before_history(
    client, auth_headers, db_engine, lagging_app_clock
):
    task = await _create_task(client, auth_headers)

    r = await client.patch(
        f"{TASKS}/{task['id']}/status", json={"status": "in_progress"}, headers=auth_headers
    )

    row = await _task_row(db_engine, task["id"])
    _assert_from_db_clock(r, row, task)
    history = await _row(
        db_engine,
        "SELECT changed_at FROM task_status_history"
        " WHERE task_id = :id AND new_status = 'in_progress'",
        id=task["id"],
    )
    assert row.updated_at >= history.changed_at


async def test_task_reorder_updated_at_uses_database_clock(
    client, auth_headers, db_engine, lagging_app_clock
):
    await _create_task(client, auth_headers, "first")
    second = await _create_task(client, auth_headers, "second")

    # Same column, new position: the update changes only tasks.position.
    r = await client.patch(
        f"{TASKS}/reorder",
        json={"task_id": second["id"], "status": "todo", "after_id": None},
        headers=auth_headers,
    )

    _assert_from_db_clock(r, await _task_row(db_engine, second["id"]), second)


async def test_task_reorder_renumber_updated_at_uses_database_clock(
    client, auth_headers, db_engine, lagging_app_clock
):
    tasks = []
    for title in ("a", "b", "c"):
        r = await client.post(TASKS, json={"title": title, "position": "5"}, headers=auth_headers)
        assert r.status_code == 200, r.text
        tasks.append(r.json())
    a, b, c = tasks

    # Equal positions leave no room below "a": the whole column is renumbered,
    # so "b" is updated too, though it is not the task being moved.
    r = await client.patch(
        f"{TASKS}/reorder",
        json={"task_id": c["id"], "status": "todo", "after_id": a["id"]},
        headers=auth_headers,
    )

    _assert_from_db_clock(r, await _task_row(db_engine, c["id"]), c)
    neighbour = await _task_row(db_engine, b["id"])
    assert neighbour.updated_at >= neighbour.created_at
    assert neighbour.updated_at > datetime.fromisoformat(b["updated_at"])


async def test_project_patch_updated_at_uses_database_clock(
    client, auth_headers, db_engine, lagging_app_clock
):
    r = await client.post(PROJECTS, json={"name": "p"}, headers=auth_headers)
    assert r.status_code == 201, r.text
    project = r.json()
    project_id = project["id"]

    r = await client.patch(f"{PROJECTS}/{project_id}", json={"name": "q"}, headers=auth_headers)

    row = await _row(
        db_engine, "SELECT created_at, updated_at FROM projects WHERE id = :id", id=project_id
    )
    _assert_from_db_clock(r, row, project)


async def _assert_completed_at_from_db_clock(response, db_engine, task_id: int) -> None:
    assert response.status_code == 200, response.text
    row = await _row(
        db_engine, "SELECT created_at, completed_at FROM tasks WHERE id = :id", id=task_id
    )
    history = await _row(
        db_engine,
        "SELECT changed_at FROM task_status_history WHERE task_id = :id AND new_status = 'done'",
        id=task_id,
    )
    assert row.completed_at >= row.created_at
    assert row.completed_at == history.changed_at
    assert datetime.fromisoformat(response.json()["completed_at"]) == row.completed_at


async def test_task_patch_completed_at_uses_database_clock(
    client, auth_headers, db_engine, lagging_app_clock
):
    task = await _create_task(client, auth_headers)

    r = await client.patch(f"{TASKS}/{task['id']}", json={"status": "done"}, headers=auth_headers)

    await _assert_completed_at_from_db_clock(r, db_engine, task["id"])


async def test_task_status_completed_at_uses_database_clock(
    client, auth_headers, db_engine, lagging_app_clock
):
    task = await _create_task(client, auth_headers)

    r = await client.patch(
        f"{TASKS}/{task['id']}/status", json={"status": "done"}, headers=auth_headers
    )

    await _assert_completed_at_from_db_clock(r, db_engine, task["id"])


async def test_task_reorder_completed_at_uses_database_clock(
    client, auth_headers, db_engine, lagging_app_clock
):
    anchor = await _create_task(client, auth_headers, "anchor")
    r = await client.patch(
        f"{TASKS}/{anchor['id']}/status", json={"status": "done"}, headers=auth_headers
    )
    assert r.status_code == 200, r.text
    task = await _create_task(client, auth_headers)

    # Below a card already in done: the position is computed from neighbours.
    r = await client.patch(
        f"{TASKS}/reorder",
        json={"task_id": task["id"], "status": "done", "after_id": anchor["id"]},
        headers=auth_headers,
    )

    await _assert_completed_at_from_db_clock(r, db_engine, task["id"])
