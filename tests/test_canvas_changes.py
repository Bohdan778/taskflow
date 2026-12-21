"""POST /canvases/{id}/changes and the canvas's content (#215)."""

import uuid

import pytest
from sqlalchemy import text

from app.modules.canvases.schemas import ITEMS_MAX
from tests.test_canvases import URL, _canvas, _task, card

# What a batch without connectors answers about them (#221).
NO_CONNECTORS = {
    "connectors": [],
    "connector_ids": {},
    "skipped_connectors": [],
    "dropped_connectors": [],
}

TASKS = "/api/v1/tasks"


async def _post(client, headers, canvas_id, **items):
    return await client.post(f"{URL}/{canvas_id}/changes", json={"items": items}, headers=headers)


async def _content(client, headers, canvas_id) -> dict:
    r = await client.get(f"{URL}/{canvas_id}", headers=headers)
    assert r.status_code == 200, r.text
    return r.json()


@pytest.fixture
async def canvas(client, auth_headers):
    return await _canvas(client, auth_headers)


async def test_cards_are_created_and_read_back_with_their_tasks(client, auth_headers, canvas):
    t1, t2 = await _task(client, auth_headers, "one"), await _task(client, auth_headers, "two")
    c1, c2 = card(t1["id"], x=-50.5, y=20, z=2), card(t2["id"], x=300, width=480, height=72)

    r = await _post(client, auth_headers, canvas["id"], create=[c1, c2])

    assert r.status_code == 200, r.text
    body = r.json()
    assert body["skipped"] == []
    assert set(body["ids"]) == {c1["client_id"], c2["client_id"]}
    assert [i["client_id"] for i in body["items"]] == [c2["client_id"], c1["client_id"]]  # by z
    content = await _content(client, auth_headers, canvas["id"])
    assert content["items"] == body["items"]
    first = content["items"][1]
    assert first["id"] == body["ids"][c1["client_id"]]
    assert (first["kind"], first["task_id"], first["x"], first["y"], first["z"]) == (
        "task",
        t1["id"],
        -50.5,
        20.0,
        2,
    )
    assert (first["project_id"], first["parent_id"], first["data"]) == (None, None, {})
    assert [t["title"] for t in content["tasks"]] == ["one", "two"]
    assert content["tasks"][0] == t1
    assert content["canvas"]["updated_at"] > canvas["updated_at"]


async def test_a_repeated_batch_creates_nothing_new(client, auth_headers, canvas, db_engine):
    t = await _task(client, auth_headers)
    batch = {"create": [card(t["id"])]}
    first = (await _post(client, auth_headers, canvas["id"], **batch)).json()
    updated_at = (await _content(client, auth_headers, canvas["id"]))["canvas"]["updated_at"]

    again = await _post(client, auth_headers, canvas["id"], **batch)

    assert again.status_code == 200, again.text
    assert again.json() == first
    content = await _content(client, auth_headers, canvas["id"])
    assert len(content["items"]) == 1
    assert content["canvas"]["updated_at"] == updated_at


async def test_a_repeat_returns_the_item_as_it_is_now(client, auth_headers, canvas):
    t = await _task(client, auth_headers)
    c = card(t["id"])
    item_id = (await _post(client, auth_headers, canvas["id"], create=[c])).json()["ids"][
        c["client_id"]
    ]
    await _post(client, auth_headers, canvas["id"], update=[{"id": item_id, "x": 99}])

    again = (await _post(client, auth_headers, canvas["id"], create=[c])).json()

    assert again["ids"] == {c["client_id"]: item_id}
    assert again["items"][0]["x"] == 99


async def test_a_client_id_reused_for_another_task_is_409(client, auth_headers, canvas):
    t1, t2 = await _task(client, auth_headers), await _task(client, auth_headers)
    c = card(t1["id"])
    first = (await _post(client, auth_headers, canvas["id"], create=[c])).json()

    r = await _post(client, auth_headers, canvas["id"], create=[{**c, "task_id": t2["id"]}])

    assert r.status_code == 409, r.text
    assert r.json()["error"]["code"] == "client_id_taken"
    assert (await _content(client, auth_headers, canvas["id"]))["items"] == first["items"]


async def test_update_moves_resizes_and_relayers(client, auth_headers, canvas):
    t = await _task(client, auth_headers)
    c = card(t["id"])
    item = (await _post(client, auth_headers, canvas["id"], create=[c])).json()["items"][0]

    r = await _post(
        client,
        auth_headers,
        canvas["id"],
        update=[{"id": item["id"], "x": 10, "y": -10, "width": 300, "height": 120, "z": 5}],
    )

    assert r.status_code == 200, r.text
    [saved] = r.json()["items"]
    assert (saved["x"], saved["y"], saved["width"], saved["height"], saved["z"]) == (
        10,
        -10,
        300,
        120,
        5,
    )
    assert saved["updated_at"] > item["updated_at"]
    assert saved["created_at"] == item["created_at"]
    assert r.json()["ids"] == {}


async def test_an_update_that_changes_nothing_leaves_the_canvas_where_it_was(
    client, auth_headers, canvas
):
    t = await _task(client, auth_headers)
    item = (await _post(client, auth_headers, canvas["id"], create=[card(t["id"])])).json()[
        "items"
    ][0]
    before = await _content(client, auth_headers, canvas["id"])

    r = await _post(
        client,
        auth_headers,
        canvas["id"],
        update=[{"id": item["id"], "x": item["x"], "width": 240}],
    )
    r2 = await _post(client, auth_headers, canvas["id"], update=[{"id": item["id"]}])

    assert r.status_code == r2.status_code == 200, (r.text, r2.text)
    assert r.json()["items"] == r2.json()["items"] == [item]
    assert await _content(client, auth_headers, canvas["id"]) == before


async def test_update_of_an_item_not_on_the_canvas_is_skipped(client, auth_headers, canvas):
    other = await _canvas(client, auth_headers, name="Other")
    t1, t2 = await _task(client, auth_headers), await _task(client, auth_headers)
    elsewhere = (await _post(client, auth_headers, other["id"], create=[card(t1["id"])])).json()
    here = (await _post(client, auth_headers, canvas["id"], create=[card(t2["id"])])).json()
    foreign_id = elsewhere["items"][0]["id"]
    own_id = here["items"][0]["id"]

    r = await _post(
        client,
        auth_headers,
        canvas["id"],
        update=[{"id": 999999, "x": 1}, {"id": foreign_id, "x": 1}, {"id": own_id, "x": 1}],
    )

    assert r.status_code == 200, r.text
    assert r.json()["skipped"] == [999999, foreign_id]
    assert [i["id"] for i in r.json()["items"]] == [own_id]
    assert (await _content(client, auth_headers, other["id"]))["items"][0]["x"] == 0


async def test_delete_removes_items_and_ignores_ids_not_on_the_canvas(client, auth_headers, canvas):
    other = await _canvas(client, auth_headers, name="Other")
    t1, t2 = await _task(client, auth_headers), await _task(client, auth_headers)
    elsewhere = (await _post(client, auth_headers, other["id"], create=[card(t1["id"])])).json()
    here = (await _post(client, auth_headers, canvas["id"], create=[card(t2["id"])])).json()

    r = await _post(
        client,
        auth_headers,
        canvas["id"],
        delete=[here["items"][0]["id"], elsewhere["items"][0]["id"], 999999],
    )

    assert r.status_code == 200, r.text
    assert r.json() == {**NO_CONNECTORS, "items": [], "ids": {}, "skipped": []}
    assert (await _content(client, auth_headers, canvas["id"]))["items"] == []
    assert len((await _content(client, auth_headers, other["id"]))["items"]) == 1
    assert (await client.get(f"{TASKS}/{t2['id']}", headers=auth_headers)).status_code == 200


async def test_an_item_updated_and_deleted_in_one_batch_is_gone(client, auth_headers, canvas):
    """Deletes come first, so the update finds no item and is skipped."""
    t = await _task(client, auth_headers)
    c = card(t["id"])
    first = (await _post(client, auth_headers, canvas["id"], create=[c])).json()
    item_id = first["ids"][c["client_id"]]

    r = await _post(
        client, auth_headers, canvas["id"], update=[{"id": item_id, "x": 5}], delete=[item_id]
    )

    assert r.json() == {**NO_CONNECTORS, "items": [], "ids": {}, "skipped": [item_id]}
    assert (await _content(client, auth_headers, canvas["id"]))["items"] == []


@pytest.mark.parametrize("same_client_id", [True, False])
async def test_a_card_removed_and_put_back_in_one_batch_stays(
    client, auth_headers, canvas, same_client_id
):
    """Remove a card, then undo, both in one batch: the card is on the
    canvas afterwards (a new item), not refused as a second card of its
    task nor lost as a repeat of the deleted one."""
    t = await _task(client, auth_headers)
    c = card(t["id"])
    item_id = (await _post(client, auth_headers, canvas["id"], create=[c])).json()["ids"][
        c["client_id"]
    ]
    again = card(t["id"], x=50)
    if same_client_id:
        again["client_id"] = c["client_id"]

    r = await _post(client, auth_headers, canvas["id"], delete=[item_id], create=[again])

    assert r.status_code == 200, r.text
    [item] = r.json()["items"]
    assert item["id"] != item_id
    assert r.json()["ids"] == {again["client_id"]: item["id"]}
    content = await _content(client, auth_headers, canvas["id"])
    assert [(i["id"], i["task_id"], i["x"]) for i in content["items"]] == [
        (item["id"], t["id"], 50)
    ]


async def test_an_empty_batch_changes_nothing(client, auth_headers, canvas):
    r = await client.post(f"{URL}/{canvas['id']}/changes", json={}, headers=auth_headers)
    assert r.status_code == 200, r.text
    assert r.json() == {**NO_CONNECTORS, "items": [], "ids": {}, "skipped": []}
    content = await _content(client, auth_headers, canvas["id"])
    assert content["canvas"]["updated_at"] == canvas["updated_at"]


@pytest.mark.parametrize("kind", ["note", "text", "shape", "drawing", "board"])
async def test_kinds_other_than_task_are_not_taken_yet(client, auth_headers, canvas, kind):
    t = await _task(client, auth_headers)
    r = await _post(client, auth_headers, canvas["id"], create=[card(t["id"], kind=kind)])
    assert r.status_code == 422, r.text


@pytest.mark.parametrize(
    "change",
    [
        {"width": 199},
        {"width": 481},
        {"height": 71},
        {"x": 1_000_001},
        {"y": -1_000_001},
        {"x": "NaN"},
        {"x": "Infinity"},
        {"z": 2**31},
        {"client_id": "not-a-uuid"},
        {"task_id": 0},
        {"data": {"color": "red"}},
        {"project_id": 1},
        {"parent_id": 0},
        {"parent_client_id": "not-a-uuid"},
    ],
)
async def test_create_rejects_an_invalid_card(client, auth_headers, canvas, change):
    t = await _task(client, auth_headers)
    r = await _post(client, auth_headers, canvas["id"], create=[{**card(t["id"]), **change}])
    assert r.status_code == 422, r.text
    assert (await _content(client, auth_headers, canvas["id"]))["items"] == []


@pytest.mark.parametrize(
    "change",
    [
        {"width": 199},
        {"width": 481},
        {"height": 71},
        {"data": {"color": "red"}},
    ],
)
async def test_update_that_does_not_fit_a_card_is_422_and_saves_nothing(
    client, auth_headers, canvas, change
):
    t = await _task(client, auth_headers)
    item = (await _post(client, auth_headers, canvas["id"], create=[card(t["id"])])).json()[
        "items"
    ][0]

    r = await _post(
        client, auth_headers, canvas["id"], update=[{"id": item["id"], "x": 7, **change}]
    )

    assert r.status_code == 422, r.text
    assert (await _content(client, auth_headers, canvas["id"]))["items"] == [item]


@pytest.mark.parametrize(
    "change",
    [
        {"x": None},
        {"width": 0},
        {"width": -5},
        {"data": None},
        {"z": None},
        {"x": 2_000_000},
        {"task_id": 5},
        {"kind": "note"},
    ],
)
async def test_update_rejects_invalid_values(client, auth_headers, canvas, change):
    r = await _post(client, auth_headers, canvas["id"], update=[{"id": 1, **change}])
    assert r.status_code == 422, r.text


async def test_data_over_64_kb_is_refused(client, auth_headers, canvas):
    r = await _post(
        client, auth_headers, canvas["id"], update=[{"id": 1, "data": {"t": "x" * 65536}}]
    )
    assert r.status_code == 422, r.text
    assert "65536 bytes" in r.text


async def test_data_the_database_finds_too_large_is_422_not_500(
    client, auth_headers, canvas, monkeypatch
):
    """1e300 is 6 characters of JSON but 301 digits in jsonb's text, so the
    schema lets the data through and the CHECK refuses it. No kind keeps
    such data yet: the card's own check is switched off here."""
    from app.modules.canvases import service

    monkeypatch.setattr(service, "_check_item", lambda item: None)
    t = await _task(client, auth_headers)
    item = (await _post(client, auth_headers, canvas["id"], create=[card(t["id"])])).json()[
        "items"
    ][0]

    r = await _post(
        client,
        auth_headers,
        canvas["id"],
        update=[{"id": item["id"], "data": {"n": [1e300] * 250}}],
    )

    assert r.status_code == 422, r.text
    assert "65536 bytes" in r.text
    assert (await _content(client, auth_headers, canvas["id"]))["items"] == [item]


async def test_the_same_client_id_or_update_twice_in_a_batch_is_422(client, auth_headers, canvas):
    t1, t2 = await _task(client, auth_headers), await _task(client, auth_headers)
    client_id = str(uuid.uuid4())
    twice = [card(t1["id"], client_id=client_id), card(t2["id"], client_id=client_id)]
    assert (await _post(client, auth_headers, canvas["id"], create=twice)).status_code == 422
    updates = [{"id": 1, "x": 1}, {"id": 1, "x": 2}]
    assert (await _post(client, auth_headers, canvas["id"], update=updates)).status_code == 422


async def test_a_card_of_another_users_task_is_404_and_saves_nothing(
    client, auth_headers, other_auth_headers, canvas
):
    own = await _task(client, auth_headers)
    foreign = await _task(client, other_auth_headers)

    for task_id in (foreign["id"], 999999):
        r = await _post(client, auth_headers, canvas["id"], create=[card(own["id"]), card(task_id)])
        assert r.status_code == 404, r.text
        assert r.json()["error"]["message"] == "Task not found"
    assert (await _content(client, auth_headers, canvas["id"]))["items"] == []


@pytest.mark.parametrize("where", ["same batch", "earlier batch"])
async def test_a_task_is_on_a_canvas_only_once(client, auth_headers, canvas, where):
    t = await _task(client, auth_headers)
    if where == "earlier batch":
        await _post(client, auth_headers, canvas["id"], create=[card(t["id"])])
        create = [card(t["id"])]
    else:
        create = [card(t["id"]), card(t["id"])]

    r = await _post(client, auth_headers, canvas["id"], create=create)

    assert r.status_code == 409, r.text
    assert r.json()["error"]["code"] == "task_already_on_canvas"
    expected = 1 if where == "earlier batch" else 0
    assert len((await _content(client, auth_headers, canvas["id"]))["items"]) == expected


async def test_a_task_can_be_on_several_canvases(client, auth_headers, canvas):
    other = await _canvas(client, auth_headers, name="Other")
    t = await _task(client, auth_headers)
    for c in (canvas, other):
        r = await _post(client, auth_headers, c["id"], create=[card(t["id"])])
        assert r.status_code == 200, r.text


async def test_one_bad_change_leaves_the_canvas_untouched(client, auth_headers, canvas):
    t1, t2, t3 = [await _task(client, auth_headers, f"t{i}") for i in range(3)]
    first = (await _post(client, auth_headers, canvas["id"], create=[card(t1["id"])])).json()
    item = first["items"][0]
    before = await _content(client, auth_headers, canvas["id"])

    # A valid delete, a valid create and a second card of the same task.
    r = await _post(
        client,
        auth_headers,
        canvas["id"],
        delete=[item["id"]],
        create=[card(t1["id"]), card(t2["id"]), card(t2["id"])],
    )
    assert r.status_code == 409, r.text
    # A bad update after valid creates.
    r = await _post(
        client,
        auth_headers,
        canvas["id"],
        create=[card(t3["id"])],
        update=[{"id": item["id"], "width": 10}],
    )
    assert r.status_code == 422, r.text

    assert await _content(client, auth_headers, canvas["id"]) == before


async def _fill(db_engine, canvas_id: int, user_id: int, count: int) -> None:
    """count task cards on the canvas, each with a task of its own, written
    past the API (2000 batches would take long)."""
    async with db_engine.begin() as conn:
        await conn.execute(
            text(
                "WITH new AS ("
                " INSERT INTO tasks (title, position, priority, status, user_id)"
                " SELECT 'f' || n, n, 3, 'todo', :user FROM generate_series(1, :count) AS n"
                " RETURNING id)"
                " INSERT INTO canvas_items (canvas_id, kind, task_id, client_id,"
                " x, y, width, height, z, data)"
                " SELECT :canvas, 'task', id, gen_random_uuid(), 0, 0, 240, 96, 0, '{}' FROM new"
            ),
            {"user": user_id, "count": count, "canvas": canvas_id},
        )


async def test_2000_items_fit_and_the_2001st_is_refused(
    client, auth_headers, user, canvas, db_engine
):
    await _fill(db_engine, canvas["id"], user["id"], ITEMS_MAX - 2)
    t1, t2, t3 = [await _task(client, auth_headers, f"t{i}") for i in range(3)]

    full = await _post(client, auth_headers, canvas["id"], create=[card(t1["id"]), card(t2["id"])])
    assert full.status_code == 200, full.text
    over = await _post(client, auth_headers, canvas["id"], create=[card(t3["id"])])
    assert over.status_code == 409, over.text
    assert over.json()["error"]["code"] == "canvas_items_limit"
    assert len((await _content(client, auth_headers, canvas["id"]))["items"]) == ITEMS_MAX

    # The limit is on the canvas after the batch: one out, one in.
    swap = await _post(
        client,
        auth_headers,
        canvas["id"],
        create=[card(t3["id"])],
        delete=[full.json()["items"][0]["id"]],
    )
    assert swap.status_code == 200, swap.text


async def test_a_batch_of_2000_cards_is_saved_at_once(
    client, auth_headers, user, canvas, db_engine
):
    async with db_engine.begin() as conn:
        rows = await conn.execute(
            text(
                "INSERT INTO tasks (title, position, priority, status, user_id)"
                " SELECT 'b' || n, n, 3, 'todo', :user FROM generate_series(1, :count) AS n"
                " RETURNING id"
            ),
            {"user": user["id"], "count": ITEMS_MAX},
        )
        task_ids = [row.id for row in rows]

    r = await _post(client, auth_headers, canvas["id"], create=[card(i) for i in task_ids])

    assert r.status_code == 200, r.text
    assert len(r.json()["ids"]) == ITEMS_MAX
    listed = (await client.get(URL, headers=auth_headers)).json()
    assert listed[0]["items_count"] == ITEMS_MAX


async def test_a_deleted_task_leaves_every_canvas(client, auth_headers, canvas):
    other = await _canvas(client, auth_headers, name="Other")
    t, keep = await _task(client, auth_headers), await _task(client, auth_headers)
    await _post(client, auth_headers, canvas["id"], create=[card(t["id"]), card(keep["id"])])
    await _post(client, auth_headers, other["id"], create=[card(t["id"])])

    assert (await client.delete(f"{TASKS}/{t['id']}", headers=auth_headers)).status_code == 204

    here = await _content(client, auth_headers, canvas["id"])
    assert [i["task_id"] for i in here["items"]] == [keep["id"]]
    assert [x["id"] for x in here["tasks"]] == [keep["id"]]
    assert (await _content(client, auth_headers, other["id"]))["items"] == []


async def test_a_card_of_a_foreign_task_written_past_the_api_does_not_leak(
    client, auth_headers, other_auth_headers, canvas, db_engine
):
    own = await _task(client, auth_headers, "mine")
    await _post(client, auth_headers, canvas["id"], create=[card(own["id"])])
    foreign = await _task(client, other_auth_headers, "secret")
    client_id = uuid.uuid4()
    async with db_engine.begin() as conn:
        foreign_item = await conn.scalar(
            text(
                "INSERT INTO canvas_items (canvas_id, kind, task_id, client_id,"
                " x, y, width, height, z, data)"
                " VALUES (:c, 'task', :t, :cid, 0, 0, 240, 96, 0, '{}') RETURNING id"
            ),
            {"c": canvas["id"], "t": foreign["id"], "cid": client_id},
        )

    content = await _content(client, auth_headers, canvas["id"])
    assert [t["title"] for t in content["tasks"]] == ["mine"]
    assert [i["task_id"] for i in content["items"]] == [own["id"]]
    assert "secret" not in str(content)
    # Nor in the list, a batch's update or a duplicate.
    [listed] = (await client.get(URL, headers=auth_headers)).json()
    assert listed["items_count"] == len(listed["preview"]) == 1
    r = await _post(client, auth_headers, canvas["id"], update=[{"id": foreign_item, "x": 1}])
    assert r.json() == {**NO_CONNECTORS, "items": [], "ids": {}, "skipped": [foreign_item]}
    copy = (await client.post(f"{URL}/{canvas['id']}/duplicate", headers=auth_headers)).json()
    copied = await _content(client, auth_headers, copy["id"])
    assert [i["task_id"] for i in copied["items"]] == [own["id"]]


async def test_status_change_in_tasks_shows_on_the_card(client, auth_headers, canvas):
    t = await _task(client, auth_headers)
    await _post(client, auth_headers, canvas["id"], create=[card(t["id"])])

    await client.patch(f"{TASKS}/{t['id']}/status", json={"status": "done"}, headers=auth_headers)

    assert (await _content(client, auth_headers, canvas["id"]))["tasks"][0]["status"] == "done"


async def test_moving_a_card_does_not_change_its_task(client, auth_headers, canvas):
    t = await _task(client, auth_headers)
    item = (await _post(client, auth_headers, canvas["id"], create=[card(t["id"])])).json()[
        "items"
    ][0]
    await _post(client, auth_headers, canvas["id"], update=[{"id": item["id"], "x": 400}])
    assert (await client.get(f"{TASKS}/{t['id']}", headers=auth_headers)).json() == t
