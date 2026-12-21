"""Canvas requests racing another transaction (#215, as #78 and #81 for
tasks and events): each answers as if it ran entirely before or entirely
after the other one, never with a 500 and never past a limit."""

import asyncio
import uuid

from sqlalchemy import text

from app.modules.canvases.schemas import CANVASES_MAX, ITEMS_MAX
from app.modules.canvases.service import CANVASES_LOCK
from tests.locks import blocked_by, run_after_commit_of
from tests.test_canvas_changes import _fill
from tests.test_canvases import URL, _canvas, _task, card

# What a batch without connectors answers about them (#221).
NO_CONNECTORS = {
    "connectors": [],
    "connector_ids": {},
    "skipped_connectors": [],
    "dropped_connectors": [],
}


async def _items(db_engine, canvas_id: int) -> list:
    async with db_engine.connect() as conn:
        rows = await conn.execute(
            text("SELECT task_id FROM canvas_items WHERE canvas_id = :c ORDER BY id"),
            {"c": canvas_id},
        )
        return [row.task_id for row in rows]


async def test_card_of_a_task_being_deleted_is_404_and_saves_nothing(
    client, auth_headers, db_engine
):
    """The task passed no check yet when its DELETE removes it, uncommitted:
    without ensure_linkable's lock the batch would read the task, then fail
    the foreign key check with 500 once the DELETE commits."""
    c = await _canvas(client, auth_headers)
    keep, gone = await _task(client, auth_headers), await _task(client, auth_headers)
    request = client.post(
        f"{URL}/{c['id']}/changes",
        json={"items": {"create": [card(keep["id"]), card(gone["id"])]}},
        headers=auth_headers,
    )
    async with db_engine.connect() as conn:
        await conn.execute(text("DELETE FROM tasks WHERE id = :id"), {"id": gone["id"]})
        r = await run_after_commit_of(conn, request)

    assert r.status_code == 404, r.text
    assert r.json()["error"]["message"] == "Task not found"
    assert await _items(db_engine, c["id"]) == []


async def test_update_of_a_card_whose_task_is_being_deleted_is_skipped(
    client, auth_headers, db_engine
):
    """The DELETE of the task has removed its card, uncommitted. Without the
    row lock the batch would read the card and its UPDATE would change
    nothing (a 500 from the ORM)."""
    c = await _canvas(client, auth_headers)
    t = await _task(client, auth_headers)
    r = await client.post(
        f"{URL}/{c['id']}/changes",
        json={"items": {"create": [card(t["id"])]}},
        headers=auth_headers,
    )
    item_id = r.json()["items"][0]["id"]
    request = client.post(
        f"{URL}/{c['id']}/changes",
        json={"items": {"update": [{"id": item_id, "x": 10}]}},
        headers=auth_headers,
    )
    async with db_engine.connect() as conn:
        await conn.execute(text("DELETE FROM tasks WHERE id = :id"), {"id": t["id"]})
        r = await run_after_commit_of(conn, request)

    assert r.status_code == 200, r.text
    assert r.json() == {**NO_CONNECTORS, "items": [], "ids": {}, "skipped": [item_id]}


async def test_card_saved_past_the_api_meanwhile_is_a_409_not_a_500(
    client, auth_headers, db_engine
):
    """A writer that skips the canvas lock saves a card of the same task:
    the batch's own check does not see it yet, and its insert waits on the
    unique index until that writer commits."""
    c = await _canvas(client, auth_headers)
    t = await _task(client, auth_headers)
    request = client.post(
        f"{URL}/{c['id']}/changes",
        json={"items": {"create": [card(t["id"])]}},
        headers=auth_headers,
    )
    async with db_engine.connect() as conn:
        await conn.execute(
            text(
                "INSERT INTO canvas_items (canvas_id, kind, task_id, client_id,"
                " x, y, width, height, z, data)"
                " VALUES (:c, 'task', :t, :cid, 0, 0, 240, 96, 0, '{}')"
            ),
            {"c": c["id"], "t": t["id"], "cid": uuid.uuid4()},
        )
        r = await run_after_commit_of(conn, request)

    assert r.status_code == 409, r.text
    assert r.json()["error"]["code"] == "task_already_on_canvas"
    assert await _items(db_engine, c["id"]) == [t["id"]]


async def test_two_batches_at_once_cannot_pass_the_item_limit(
    client, auth_headers, user, db_engine
):
    """Another batch holds the canvas and adds the last free item: this one
    waits for it and then sees the canvas full."""
    c = await _canvas(client, auth_headers)
    await _fill(db_engine, c["id"], user["id"], ITEMS_MAX - 1)
    t1, t2 = await _task(client, auth_headers), await _task(client, auth_headers)
    request = client.post(
        f"{URL}/{c['id']}/changes",
        json={"items": {"create": [card(t2["id"])]}},
        headers=auth_headers,
    )
    async with db_engine.connect() as conn:
        # What another batch does, short of committing.
        await conn.execute(
            text("SELECT id FROM canvases WHERE id = :c FOR NO KEY UPDATE"), {"c": c["id"]}
        )
        await conn.execute(
            text(
                "INSERT INTO canvas_items (canvas_id, kind, task_id, client_id,"
                " x, y, width, height, z, data)"
                " VALUES (:c, 'task', :t, :cid, 0, 0, 240, 96, 0, '{}')"
            ),
            {"c": c["id"], "t": t1["id"], "cid": uuid.uuid4()},
        )
        r = await run_after_commit_of(conn, request)

    assert r.status_code == 409, r.text
    assert r.json()["error"]["code"] == "canvas_items_limit"
    assert len(await _items(db_engine, c["id"])) == ITEMS_MAX


async def test_two_creates_at_once_cannot_pass_the_canvas_limit(
    client, auth_headers, user, db_engine
):
    async with db_engine.begin() as conn:
        await conn.execute(
            text(
                "INSERT INTO canvases (user_id, name) "
                "SELECT :user, 'c' || n FROM generate_series(1, :count) AS n"
            ),
            {"user": user["id"], "count": CANVASES_MAX - 1},
        )
    request = client.post(URL, json={"name": "late"}, headers=auth_headers)
    async with db_engine.connect() as conn:
        # What another create does, short of committing.
        await conn.execute(
            text("SELECT pg_advisory_xact_lock(:lock, :user)"),
            {"lock": CANVASES_LOCK, "user": user["id"]},
        )
        await conn.execute(
            text("INSERT INTO canvases (user_id, name) VALUES (:user, 'first')"),
            {"user": user["id"]},
        )
        r = await run_after_commit_of(conn, request)

    assert r.status_code == 409, r.text
    assert r.json()["error"]["code"] == "canvas_limit"


async def test_duplicate_while_a_task_on_the_canvas_is_deleted_copies_without_it(
    client, auth_headers, db_engine
):
    """The DELETE has removed the task and its card, uncommitted. Without the
    lock on the cards' tasks the copy would read the card from its snapshot
    and fail the foreign key check with 500 once the DELETE commits."""
    c = await _canvas(client, auth_headers)
    keep, gone = await _task(client, auth_headers), await _task(client, auth_headers)
    await client.post(
        f"{URL}/{c['id']}/changes",
        json={"items": {"create": [card(keep["id"]), card(gone["id"])]}},
        headers=auth_headers,
    )
    request = client.post(f"{URL}/{c['id']}/duplicate", headers=auth_headers)
    async with db_engine.connect() as conn:
        await conn.execute(text("DELETE FROM tasks WHERE id = :id"), {"id": gone["id"]})
        r = await run_after_commit_of(conn, request)

    assert r.status_code == 201, r.text
    assert r.json()["items_count"] == 1
    assert await _items(db_engine, r.json()["id"]) == [keep["id"]]


async def test_change_of_a_canvas_being_deleted_is_404(client, auth_headers, db_engine):
    c = await _canvas(client, auth_headers)
    for method, path, body in [
        ("PATCH", "", {"name": "late"}),
        ("DELETE", "", None),
        ("POST", "/changes", {"items": {}}),
        ("POST", "/duplicate", None),
    ]:
        request = client.request(method, f"{URL}/{c['id']}{path}", json=body, headers=auth_headers)
        async with db_engine.connect() as conn:
            await conn.execute(text("DELETE FROM canvases WHERE id = :id"), {"id": c["id"]})
            r = await run_after_commit_of(conn, request)
        assert r.status_code == 404, (method, path, r.text)
        c = await _canvas(client, auth_headers)


async def _two_cards(client, headers, canvas_id) -> tuple[int, int, int]:
    """Two cards; their ids and the task of the second."""
    a, b = await _task(client, headers), await _task(client, headers)
    r = await client.post(
        f"{URL}/{canvas_id}/changes",
        json={"items": {"create": [card(a["id"]), card(b["id"], x=400)]}},
        headers=headers,
    )
    ids = r.json()["ids"]
    return *ids.values(), b["id"]  # type: ignore[return-value]


async def test_a_line_to_a_card_whose_task_is_being_deleted_is_dropped(
    client, auth_headers, db_engine
):
    """The task's DELETE has removed the card, uncommitted. Without the lock
    on the ends the batch would read the card and its insert would then fail
    the foreign key check with a 500 (#221)."""
    c = await _canvas(client, auth_headers)
    a, b, task_b = await _two_cards(client, auth_headers, c["id"])
    client_id = str(uuid.uuid4())
    request = client.post(
        f"{URL}/{c['id']}/changes",
        json={"connectors": {"create": [{"client_id": client_id, "source_id": a, "target_id": b}]}},
        headers=auth_headers,
    )
    async with db_engine.connect() as conn:
        await conn.execute(text("DELETE FROM tasks WHERE id = :id"), {"id": task_b})
        r = await run_after_commit_of(conn, request)

    assert r.status_code == 200, r.text
    assert r.json()["dropped_connectors"] == [client_id]
    async with db_engine.connect() as conn:
        assert await conn.scalar(text("SELECT count(*) FROM canvas_connectors")) == 0


async def test_a_task_deleted_while_a_line_to_its_card_is_saved_takes_the_line(
    client, auth_headers, db_engine
):
    """The batch holds the ends: the task's DELETE waits for it, then its
    cascade takes the card and the new line together."""
    c = await _canvas(client, auth_headers)
    a, b, task_b = await _two_cards(client, auth_headers, c["id"])
    async with db_engine.connect() as batch:
        await batch.execute(
            text("SELECT id FROM canvas_items WHERE id IN (:a, :b) FOR KEY SHARE"),
            {"a": a, "b": b},
        )
        await batch.execute(
            text(
                "INSERT INTO canvas_connectors (canvas_id, client_id, source_id, target_id, data)"
                " VALUES (:c, gen_random_uuid(), :a, :b, '{}')"
            ),
            {"c": c["id"], "a": a, "b": b},
        )
        deleted = client.delete(f"/api/v1/tasks/{task_b}", headers=auth_headers)
        r = await run_after_commit_of(batch, deleted)

    assert r.status_code == 204, r.text
    async with db_engine.connect() as conn:
        assert await conn.scalar(text("SELECT count(*) FROM canvas_connectors")) == 0


async def test_a_batch_that_deletes_a_line_does_not_deadlock_with_a_task_delete(
    client, auth_headers, db_engine
):
    """The task's DELETE holds card A and will take A's lines (the cascade).
    The batch deletes line A-X and draws a new line from A. Had it deleted
    the line before locking A, it would hold the line the cascade needs
    while waiting on A: a deadlock, a 500 for one of them (#221 review).
    It locks A first, so it waits holding nothing the DELETE needs."""
    c = await _canvas(client, auth_headers)
    tasks = [await _task(client, auth_headers, f"t{i}") for i in range(3)]
    r = await client.post(
        f"{URL}/{c['id']}/changes",
        json={"items": {"create": [card(t["id"], x=300 * i) for i, t in enumerate(tasks)]}},
        headers=auth_headers,
    )
    a, x, y = r.json()["ids"].values()
    r = await client.post(
        f"{URL}/{c['id']}/changes",
        json={
            "connectors": {
                "create": [{"client_id": str(uuid.uuid4()), "source_id": a, "target_id": x}]
            }
        },
        headers=auth_headers,
    )
    old_line = r.json()["connectors"][0]["id"]
    new_line = str(uuid.uuid4())
    request = client.post(
        f"{URL}/{c['id']}/changes",
        json={
            "connectors": {
                "delete": [old_line],
                "create": [{"client_id": new_line, "source_id": a, "target_id": y}],
            }
        },
        headers=auth_headers,
    )
    async with db_engine.connect() as conn:
        # The DELETE of task A, step by step: its card first.
        await conn.execute(text("SELECT id FROM canvas_items WHERE id = :a FOR UPDATE"), {"a": a})
        batch = asyncio.ensure_future(request)
        try:
            assert await blocked_by(conn, until_done=batch), "the batch did not wait for card A"
            # Then the task and the cascade into A's card and lines.
            await conn.execute(text("DELETE FROM tasks WHERE id = :id"), {"id": tasks[0]["id"]})
            await conn.commit()
            r = await asyncio.wait_for(batch, timeout=10)
        finally:
            if not batch.done():
                batch.cancel()

    assert r.status_code == 200, r.text
    assert r.json()["dropped_connectors"] == [new_line]
    async with db_engine.connect() as conn:
        assert await conn.scalar(text("SELECT count(*) FROM canvas_connectors")) == 0
