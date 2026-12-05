"""A task deleted by another request while a change to it is in flight (#78).

Such a request must answer as if it ran entirely before or entirely after the
DELETE (its change, or 404), never 500."""

import asyncio
from datetime import datetime

import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from tests.locks import blocked_by

URL = "/api/v1/tasks"


async def _create(client, headers, title) -> dict:
    r = await client.post(URL, json={"title": title}, headers=headers)
    assert r.status_code == 200, r.text
    return r.json()


async def test_patch_of_plain_fields_waits_for_a_delete_and_answers_404(
    client, user, auth_headers, db_engine
):
    """The DELETE has already removed the row but not committed when PATCH
    starts. PATCH must not build on the row it read before the DELETE
    committed: an UPDATE of a row that is gone then changes nothing, and the
    request used to fail with 500."""
    t = await _create(client, auth_headers, "t")
    patch = None
    try:
        async with db_engine.connect() as conn:
            # What DELETE /tasks/{id} does, short of committing.
            await conn.execute(
                text("SELECT id FROM users WHERE id = :id FOR NO KEY UPDATE"), {"id": user["id"]}
            )
            await conn.execute(text("DELETE FROM tasks WHERE id = :id"), {"id": t["id"]})
            patch = asyncio.create_task(
                client.patch(f"{URL}/{t['id']}", json={"title": "renamed"}, headers=auth_headers)
            )
            # Only checks that the race window is hit: without the row lock
            # PATCH waits too (on its UPDATE). The fix is what the 404 below
            # checks; without it the PATCH ends in 500.
            assert await blocked_by(conn, until_done=patch), "PATCH did not wait for the DELETE"
            await conn.commit()

        r = await asyncio.wait_for(patch, timeout=10)
    finally:
        if patch is not None and not patch.done():
            patch.cancel()
    assert r.status_code == 404, r.text
    assert r.json()["error"]["message"] == "Task not found"


@pytest.fixture
def delete_tasks_after_commit(monkeypatch, db_engine):
    """From now on, every commit of a request is followed at once by another
    transaction deleting all tasks: the narrowest window a concurrent DELETE
    can hit, between the request's commit and its response.

    Assumes a request commits once, after its change: an earlier commit
    (say, by a dependency) would delete the task before the change, and the
    request would answer 404 instead of 200."""
    original_commit = AsyncSession.commit

    async def commit(self):
        await original_commit(self)
        async with db_engine.begin() as conn:
            await conn.execute(text("DELETE FROM tasks"))

    def enable():
        monkeypatch.setattr(AsyncSession, "commit", commit)

    return enable


async def test_create_answers_with_the_task_even_if_deleted_right_after_commit(
    client, auth_headers, delete_tasks_after_commit
):
    delete_tasks_after_commit()
    r = await client.post(URL, json={"title": "new"}, headers=auth_headers)
    assert r.status_code == 200, r.text
    assert r.json()["title"] == "new"
    assert r.json()["status"] == "todo"
    assert r.json()["created_at"] is not None


@pytest.mark.parametrize(
    ("path", "body", "field", "value"),
    [
        ("{id}", {"title": "renamed"}, "title", "renamed"),
        ("{id}", {"status": "done"}, "status", "done"),
        ("{id}/status", {"status": "done"}, "status", "done"),
        (
            "reorder",
            {"task_id": "{id}", "status": "in_progress", "after_id": None},
            "status",
            "in_progress",
        ),
    ],
)
async def test_change_answers_with_the_task_even_if_deleted_right_after_commit(
    client, auth_headers, delete_tasks_after_commit, path, body, field, value
):
    """The change is committed, so the response reports it, with the
    database-computed updated_at (and completed_at for done)."""
    t = await _create(client, auth_headers, "t")
    body = {k: t["id"] if v == "{id}" else v for k, v in body.items()}
    delete_tasks_after_commit()

    r = await client.patch(f"{URL}/{path.format(id=t['id'])}", json=body, headers=auth_headers)

    assert r.status_code == 200, r.text
    task = r.json()
    assert task["id"] == t["id"]
    assert task[field] == value
    assert datetime.fromisoformat(task["updated_at"]) > datetime.fromisoformat(t["updated_at"])
    assert (task["completed_at"] is not None) == (value == "done")
    assert (await client.get(f"{URL}/{t['id']}", headers=auth_headers)).status_code == 404
