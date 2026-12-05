"""A project deleted or archived by another request while a request that
depends on it is in flight (#81).

Such a request must answer as if it ran entirely before or entirely after the
other one (its change, 404 or 409), never 500."""

from datetime import datetime

import pytest
from sqlalchemy import text

from tests.locks import delete_all_after_commit, run_after_commit_of

PROJECTS = "/api/v1/projects"
TASKS = "/api/v1/tasks"


async def _project(client, headers, name="p") -> dict:
    r = await client.post(PROJECTS, json={"name": name}, headers=headers)
    assert r.status_code == 201, r.text
    return r.json()


async def _task(client, headers) -> dict:
    r = await client.post(TASKS, json={"title": "t"}, headers=headers)
    assert r.status_code == 200, r.text
    return r.json()


async def test_patch_project_waits_for_a_delete_and_answers_404(client, auth_headers, db_engine):
    """The DELETE has removed the row but not committed when PATCH starts.
    An UPDATE of a row that is gone changes nothing, and PATCH used to fail
    with 500."""
    p = await _project(client, auth_headers)
    async with db_engine.connect() as conn:
        await conn.execute(text("DELETE FROM projects WHERE id = :id"), {"id": p["id"]})
        r = await run_after_commit_of(
            conn,
            client.patch(f"{PROJECTS}/{p['id']}", json={"name": "renamed"}, headers=auth_headers),
        )
    assert r.status_code == 404, r.text
    assert r.json()["error"]["message"] == "Project not found"


async def test_create_project_answers_with_it_even_if_deleted_right_after_commit(
    client, auth_headers, monkeypatch, db_engine
):
    delete_all_after_commit(monkeypatch, db_engine, "projects")
    r = await client.post(PROJECTS, json={"name": "new"}, headers=auth_headers)
    assert r.status_code == 201, r.text
    assert r.json()["name"] == "new"
    assert r.json()["status"] == "active"


async def test_patch_project_answers_with_it_even_if_deleted_right_after_commit(
    client, auth_headers, monkeypatch, db_engine
):
    """The change is committed, so the response reports it, with the
    database-computed updated_at."""
    p = await _project(client, auth_headers)
    delete_all_after_commit(monkeypatch, db_engine, "projects")

    r = await client.patch(f"{PROJECTS}/{p['id']}", json={"name": "renamed"}, headers=auth_headers)

    assert r.status_code == 200, r.text
    assert r.json()["name"] == "renamed"
    assert datetime.fromisoformat(r.json()["updated_at"]) > datetime.fromisoformat(p["updated_at"])
    assert (await client.get(f"{PROJECTS}/{p['id']}", headers=auth_headers)).status_code == 404


async def _put_task_into(client, headers, how: str, project_id: int):
    """Create a task in the project, or move an existing one into it."""
    if how == "create":
        return lambda: client.post(
            TASKS, json={"title": "t", "project_id": project_id}, headers=headers
        )
    t = await _task(client, headers)
    return lambda: client.patch(
        f"{TASKS}/{t['id']}", json={"project_id": project_id}, headers=headers
    )


@pytest.mark.parametrize("how", ["create", "move"])
async def test_task_into_a_project_being_deleted_is_404(client, auth_headers, db_engine, how):
    """The project passed the check, then its DELETE committed before the
    task was written: the foreign key check failed with 500."""
    p = await _project(client, auth_headers)
    put = await _put_task_into(client, auth_headers, how, p["id"])
    async with db_engine.connect() as conn:
        await conn.execute(text("DELETE FROM projects WHERE id = :id"), {"id": p["id"]})
        r = await run_after_commit_of(conn, put())
    assert r.status_code == 404, r.text
    assert r.json()["error"]["message"] == "Project not found"
    tasks = (await client.get(TASKS, headers=auth_headers)).json()
    assert all(t["project_id"] is None for t in tasks), tasks


@pytest.mark.parametrize("how", ["create", "move"])
async def test_task_into_a_project_being_archived_is_409(client, auth_headers, db_engine, how):
    """Archiving forbids new tasks in the project. A task checked against the
    project just before an archive committed used to land in it anyway.
    Without the FOR SHARE lock the request does not wait for the archive
    (its FK check takes FOR KEY SHARE, which an archive does not block), so
    the wait check fails."""
    p = await _project(client, auth_headers)
    put = await _put_task_into(client, auth_headers, how, p["id"])
    async with db_engine.connect() as conn:
        await conn.execute(
            text("UPDATE projects SET status = 'archived' WHERE id = :id"), {"id": p["id"]}
        )
        r = await run_after_commit_of(conn, put())
    assert r.status_code == 409, r.text
    assert r.json()["error"]["message"] == "Project is archived"
    tasks = (await client.get(TASKS, headers=auth_headers)).json()
    assert all(t["project_id"] is None for t in tasks), tasks
