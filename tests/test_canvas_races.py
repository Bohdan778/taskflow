"""Canvas requests racing another transaction (#215, as #78 and #81 for
tasks and events): each answers as if it ran entirely before or entirely
after the other one, never with a 500 and never past a limit."""

import uuid

from sqlalchemy import text

from app.modules.canvases.schemas import CANVASES_MAX, ITEMS_MAX
from app.modules.canvases.service import CANVASES_LOCK
from tests.locks import run_after_commit_of
from tests.test_canvas_changes import _fill
from tests.test_canvases import URL, _canvas, _task, card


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
    assert r.json() == {"items": [], "ids": {}, "skipped": [item_id]}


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
