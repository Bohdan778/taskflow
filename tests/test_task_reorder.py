"""PATCH /api/v1/tasks/reorder: placing a Kanban card at a spot in a column (#9).

A column is the user's tasks with one status, ordered by (position, id), the
same order GET /tasks?status=<column>&sort=position returns."""

import asyncio
from decimal import Decimal

import pytest
from sqlalchemy import text

URL = "/api/v1/tasks"
REORDER = f"{URL}/reorder"
MISSING_ID = 999_999


async def _create(client, headers, title, **fields) -> dict:
    r = await client.post(URL, json={"title": title, **fields}, headers=headers)
    assert r.status_code == 200, r.text
    return r.json()


async def _set_status(client, headers, task, status) -> None:
    r = await client.patch(f"{URL}/{task['id']}/status", json={"status": status}, headers=headers)
    assert r.status_code == 200, r.text


async def _column(client, headers, status) -> list[str]:
    r = await client.get(URL, params={"status": status, "sort": "position"}, headers=headers)
    assert r.status_code == 200, r.text
    return [t["title"] for t in r.json()]


async def _move(client, headers, task_id, status, after_id=None):
    return await client.patch(
        REORDER,
        json={"task_id": task_id, "status": status, "after_id": after_id},
        headers=headers,
    )


def _assert_body_validation_error(r) -> None:
    """422 for the request body, not for a path parameter."""
    assert r.status_code == 422, r.text
    error = r.json()["error"]
    assert error["code"] == "validation_error"
    assert error["details"]
    assert all(d["loc"][0] == "body" for d in error["details"]), error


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


async def test_reorder_route_is_not_shadowed_by_task_id(client, auth_headers):
    r = await client.patch(REORDER, json={}, headers=auth_headers)
    assert r.status_code == 422, r.text
    # The body is validated, not "reorder" as a task id in the path.
    locations = [d["loc"] for d in r.json()["error"]["details"]]
    assert ["body", "task_id"] in locations
    assert all(loc[0] != "path" for loc in locations)


async def test_move_to_top_between_and_end_within_column(client, auth_headers):
    a = await _create(client, auth_headers, "a")
    await _create(client, auth_headers, "b")
    c = await _create(client, auth_headers, "c")

    r = await _move(client, auth_headers, c["id"], "todo")
    assert r.status_code == 200, r.text
    assert r.json()["status"] == "todo"
    assert await _column(client, auth_headers, "todo") == ["c", "a", "b"]

    r = await _move(client, auth_headers, c["id"], "todo", after_id=a["id"])
    assert r.status_code == 200, r.text
    assert await _column(client, auth_headers, "todo") == ["a", "c", "b"]

    b_id = (await client.get(URL, params={"status": "todo"}, headers=auth_headers)).json()
    b = next(t for t in b_id if t["title"] == "b")
    r = await _move(client, auth_headers, a["id"], "todo", after_id=b["id"])
    assert r.status_code == 200, r.text
    assert await _column(client, auth_headers, "todo") == ["c", "b", "a"]


async def test_move_to_other_column_changes_status_and_history(client, auth_headers, db_engine):
    a = await _create(client, auth_headers, "a")
    x = await _create(client, auth_headers, "x")
    y = await _create(client, auth_headers, "y")
    await _set_status(client, auth_headers, x, "in_progress")
    await _set_status(client, auth_headers, y, "in_progress")

    r = await _move(client, auth_headers, a["id"], "in_progress", after_id=x["id"])
    assert r.status_code == 200, r.text
    assert r.json()["status"] == "in_progress"

    assert await _column(client, auth_headers, "in_progress") == ["x", "a", "y"]
    assert await _column(client, auth_headers, "todo") == []
    assert (await _history(db_engine, a["id"]))[-1] == ("todo", "in_progress")


async def test_move_into_empty_column(client, auth_headers):
    a = await _create(client, auth_headers, "a")

    r = await _move(client, auth_headers, a["id"], "done")
    assert r.status_code == 200, r.text
    assert r.json()["status"] == "done"
    assert r.json()["completed_at"] is not None
    assert await _column(client, auth_headers, "done") == ["a"]


async def test_move_onto_same_place_keeps_order_and_writes_no_history(
    client, auth_headers, db_engine
):
    a = await _create(client, auth_headers, "a")
    b = await _create(client, auth_headers, "b")
    await _create(client, auth_headers, "c")

    r = await _move(client, auth_headers, b["id"], "todo", after_id=a["id"])
    assert r.status_code == 200, r.text
    assert await _column(client, auth_headers, "todo") == ["a", "b", "c"]
    assert await _history(db_engine, b["id"]) == [(None, "todo")]


async def test_after_id_in_other_column_is_conflict(client, auth_headers):
    a = await _create(client, auth_headers, "a")
    anchor = await _create(client, auth_headers, "anchor")
    await _set_status(client, auth_headers, anchor, "done")

    r = await _move(client, auth_headers, a["id"], "todo", after_id=anchor["id"])
    assert r.status_code == 409, r.text
    assert r.json()["error"]["code"] == "conflict"
    assert await _column(client, auth_headers, "todo") == ["a"]
    assert await _column(client, auth_headers, "done") == ["anchor"]


async def test_after_id_equal_to_task_id_is_422(client, auth_headers):
    a = await _create(client, auth_headers, "a")
    r = await _move(client, auth_headers, a["id"], "todo", after_id=a["id"])
    _assert_body_validation_error(r)


async def test_foreign_or_missing_task_and_anchor_are_404_and_change_nothing(
    client, auth_headers, other_auth_headers
):
    a = await _create(client, auth_headers, "a")
    b = await _create(client, auth_headers, "b")
    mine = await _create(client, other_auth_headers, "mine")

    foreign_task = await _move(client, other_auth_headers, a["id"], "done")
    missing_task = await _move(client, other_auth_headers, MISSING_ID, "done")
    assert foreign_task.status_code == missing_task.status_code == 404
    assert foreign_task.json() == missing_task.json()

    foreign_anchor = await _move(client, other_auth_headers, mine["id"], "todo", after_id=b["id"])
    missing_anchor = await _move(
        client, other_auth_headers, mine["id"], "todo", after_id=MISSING_ID
    )
    assert foreign_anchor.status_code == missing_anchor.status_code == 404
    assert foreign_anchor.json() == missing_anchor.json()

    assert await _column(client, auth_headers, "todo") == ["a", "b"]
    assert await _column(client, other_auth_headers, "todo") == ["mine"]


@pytest.mark.parametrize("field", ["task_id", "after_id"])
@pytest.mark.parametrize("value", [0, 2**31])
async def test_ids_outside_integer_range_are_422(client, auth_headers, field, value):
    a = await _create(client, auth_headers, "a")
    body = {"task_id": a["id"], "status": "todo", "after_id": None, field: value}
    r = await client.patch(REORDER, json=body, headers=auth_headers)
    _assert_body_validation_error(r)


# --- No room between neighbours: the column is renumbered -------------------


async def _positions(client, headers, status) -> list[Decimal]:
    r = await client.get(URL, params={"status": status, "sort": "position"}, headers=headers)
    assert r.status_code == 200, r.text
    return [Decimal(str(t["position"])) for t in r.json()]


def _strictly_increasing(values: list[Decimal]) -> bool:
    return all(a < b for a, b in zip(values, values[1:], strict=False))


async def test_move_between_equal_positions_gives_strict_order(client, auth_headers):
    a = await _create(client, auth_headers, "a", position="5")
    await _create(client, auth_headers, "b", position="5")
    c = await _create(client, auth_headers, "c", position="5")

    r = await _move(client, auth_headers, c["id"], "todo", after_id=a["id"])
    assert r.status_code == 200, r.text
    assert await _column(client, auth_headers, "todo") == ["a", "c", "b"]
    assert _strictly_increasing(await _positions(client, auth_headers, "todo"))


async def test_repeated_inserts_at_one_spot_keep_order(client, auth_headers):
    a = await _create(client, auth_headers, "a")
    await _create(client, auth_headers, "b")

    # Halving the gap below "a" 40 times needs more than 10 decimal places.
    for i in range(40):
        t = await _create(client, auth_headers, f"t{i}")
        r = await _move(client, auth_headers, t["id"], "todo", after_id=a["id"])
        assert r.status_code == 200, r.text

    expected = ["a"] + [f"t{i}" for i in reversed(range(40))] + ["b"]
    assert await _column(client, auth_headers, "todo") == expected
    assert _strictly_increasing(await _positions(client, auth_headers, "todo"))


async def test_move_to_end_near_position_limit(client, auth_headers):
    a = await _create(client, auth_headers, "a", position="9999999999.5")
    b = await _create(client, auth_headers, "b", position="1")

    r = await _move(client, auth_headers, b["id"], "todo", after_id=a["id"])
    assert r.status_code == 200, r.text
    assert await _column(client, auth_headers, "todo") == ["a", "b"]


async def test_move_to_top_near_negative_limit(client, auth_headers):
    await _create(client, auth_headers, "a", position="-9999999999.5")
    b = await _create(client, auth_headers, "b", position="1")

    r = await _move(client, auth_headers, b["id"], "todo")
    assert r.status_code == 200, r.text
    assert await _column(client, auth_headers, "todo") == ["b", "a"]


async def test_concurrent_moves_to_same_spot_get_distinct_positions(client, auth_headers):
    a = await _create(client, auth_headers, "a")
    await _create(client, auth_headers, "b")
    x = await _create(client, auth_headers, "x")
    y = await _create(client, auth_headers, "y")

    rx, ry = await asyncio.gather(
        _move(client, auth_headers, x["id"], "todo", after_id=a["id"]),
        _move(client, auth_headers, y["id"], "todo", after_id=a["id"]),
    )
    assert rx.status_code == ry.status_code == 200, (rx.text, ry.text)

    column = await _column(client, auth_headers, "todo")
    assert column[0] == "a"
    assert column[-1] == "b"
    assert sorted(column[1:3]) == ["x", "y"]
    assert _strictly_increasing(await _positions(client, auth_headers, "todo"))


async def test_concurrent_status_change_and_move_keep_history_chained(
    client, auth_headers, db_engine
):
    """A "mark done" click and a drag of the same card at the same time must
    not both start from the old status: every history record has to begin
    where the previous one ended (analytics reads this chain)."""
    for i in range(5):
        t = await _create(client, auth_headers, f"t{i}")
        await asyncio.gather(
            client.patch(f"{URL}/{t['id']}/status", json={"status": "done"}, headers=auth_headers),
            _move(client, auth_headers, t["id"], "in_progress"),
        )
        history = await _history(db_engine, t["id"])
        for (_, ended), (started, _) in zip(history, history[1:], strict=False):
            assert started == ended, history


async def test_concurrent_create_and_move_to_end_get_distinct_positions(client, auth_headers):
    """POST /tasks appends at max(position) + step, and a drop below the
    user's last card computes the same value; run at once, they must still
    get distinct positions."""
    for i in range(10):
        moved = await _create(client, auth_headers, f"moved{i}")
        anchor = await _create(client, auth_headers, f"anchor{i}")
        rc, rm = await asyncio.gather(
            client.post(URL, json={"title": f"new{i}"}, headers=auth_headers),
            _move(client, auth_headers, moved["id"], "todo", after_id=anchor["id"]),
        )
        assert rc.status_code == rm.status_code == 200, (rc.text, rm.text)
        assert _strictly_increasing(await _positions(client, auth_headers, "todo"))


async def test_delete_waits_for_board_lock(client, user, auth_headers, db_engine):
    """DELETE /tasks/{id} takes the board lock like every other request that
    changes a column, so it cannot remove a card while a move builds on it."""
    t = await _create(client, auth_headers, "t")
    delete = None
    try:
        async with db_engine.connect() as conn:
            # Hold the lock as a move in progress would (see lock_board).
            await conn.execute(
                text("SELECT id FROM users WHERE id = :id FOR NO KEY UPDATE"), {"id": user["id"]}
            )
            delete = asyncio.create_task(client.delete(f"{URL}/{t['id']}", headers=auth_headers))
            assert await _blocked_by(conn, until_done=delete), (
                "DELETE did not wait for the board lock"
            )
            await conn.rollback()

        r = await asyncio.wait_for(delete, timeout=10)
    finally:
        if delete is not None and not delete.done():
            delete.cancel()
    assert r.status_code == 204, r.text
    assert (await client.get(f"{URL}/{t['id']}", headers=auth_headers)).status_code == 404


async def _blocked_by(conn, until_done: asyncio.Task, timeout: float = 5.0) -> bool:
    """Wait until another backend waits on a lock this connection holds.
    False if until_done finishes first (it did not wait) or on timeout."""
    loop = asyncio.get_running_loop()
    deadline = loop.time() + timeout
    while loop.time() < deadline and not until_done.done():
        # pg_stat_activity is a per-transaction snapshot: refresh it each time.
        await conn.execute(text("SELECT pg_stat_clear_snapshot()"))
        waiting = await conn.scalar(
            text(
                "SELECT count(*) FROM pg_stat_activity "
                "WHERE pg_backend_pid() = ANY(pg_blocking_pids(pid))"
            )
        )
        if waiting:
            return True
        await asyncio.sleep(0.05)
    return False


async def test_concurrent_delete_of_anchor_and_move_never_fail(client, auth_headers):
    """Deleting after_id while /reorder renumbers a full column used to answer
    500 (the anchor vanished between reading it and renumbering). Equal
    positions leave no room, so every move here that runs first renumbers the
    column. The two requests are started in alternating order."""
    for i in range(10):
        anchor = await _create(client, auth_headers, f"anchor{i}", position="5")
        await _create(client, auth_headers, f"below{i}", position="5")
        moved = await _create(client, auth_headers, f"moved{i}", position="5")
        delete = client.delete(f"{URL}/{anchor['id']}", headers=auth_headers)
        move = _move(client, auth_headers, moved["id"], "todo", after_id=anchor["id"])
        if i % 2:
            rm, rd = await asyncio.gather(move, delete)
        else:
            rd, rm = await asyncio.gather(delete, move)
        assert rd.status_code == 204, rd.text
        # The move either ran first (200) or found the anchor gone (404).
        assert rm.status_code in (200, 404), rm.text
        if rm.status_code == 404:
            assert rm.json()["error"]["message"] == "after_id task not found"
        else:
            assert _strictly_increasing(await _positions(client, auth_headers, "todo"))
