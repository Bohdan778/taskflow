"""Connectors between the items of a canvas (#221, spec 6.7 and 9)."""

import uuid

import pytest
from sqlalchemy import text

from app.modules.canvases.schemas import CONNECTORS_MAX
from tests.test_canvas_sections import section
from tests.test_canvases import URL, _canvas, _task, card

TASKS = "/api/v1/tasks"

DEFAULT_DATA = {
    "arrows": "end",
    "line": "solid",
    "color": "default",
    "label": "",
    "source_side": None,
    "target_side": None,
}


def line(source: int | str, target: int | str, **extra) -> dict:
    """A connector create; an int end is an item's id, a str its client_id."""
    ends = {}
    for name, end in (("source", source), ("target", target)):
        ends[f"{name}_id" if isinstance(end, int) else f"{name}_client_id"] = end
    return {"client_id": str(uuid.uuid4()), **ends, **extra}


async def _post(client, headers, canvas_id, items=None, connectors=None):
    body = {}
    if items is not None:
        body["items"] = items
    if connectors is not None:
        body["connectors"] = connectors
    return await client.post(f"{URL}/{canvas_id}/changes", json=body, headers=headers)


async def _save(client, headers, canvas_id, items=None, connectors=None) -> dict:
    r = await _post(client, headers, canvas_id, items, connectors)
    assert r.status_code == 200, r.text
    return r.json()


async def _content(client, headers, canvas_id) -> dict:
    r = await client.get(f"{URL}/{canvas_id}", headers=headers)
    assert r.status_code == 200, r.text
    return r.json()


async def _cards(client, headers, canvas_id, count=2) -> list[int]:
    """count cards on the canvas, each with a task of its own; their ids."""
    cards = [card((await _task(client, headers, f"t{i}"))["id"], x=300 * i) for i in range(count)]
    body = await _save(client, headers, canvas_id, {"create": cards})
    return [body["ids"][c["client_id"]] for c in cards]


@pytest.fixture
async def canvas(client, auth_headers):
    return await _canvas(client, auth_headers)


async def test_a_connector_between_two_cards_is_saved_and_read_back(client, auth_headers, canvas):
    a, b = await _cards(client, auth_headers, canvas["id"])
    before = (await _content(client, auth_headers, canvas["id"]))["canvas"]["updated_at"]
    c = line(a, b)

    body = await _save(client, auth_headers, canvas["id"], connectors={"create": [c]})

    [saved] = body["connectors"]
    assert body["connector_ids"] == {c["client_id"]: saved["id"]}
    assert body["skipped_connectors"] == []
    assert body["dropped_connectors"] == []
    assert (saved["client_id"], saved["source_id"], saved["target_id"]) == (c["client_id"], a, b)
    assert saved["data"] == DEFAULT_DATA
    content = await _content(client, auth_headers, canvas["id"])
    assert content["connectors"] == body["connectors"]
    assert content["canvas"]["updated_at"] > before


async def test_a_connector_to_items_made_in_the_same_batch(client, auth_headers, canvas):
    t = await _task(client, auth_headers)
    c, s = card(t["id"]), section()
    link = line(c["client_id"], s["client_id"], data={"arrows": "both"})

    body = await _save(client, auth_headers, canvas["id"], {"create": [c, s]}, {"create": [link]})

    [saved] = body["connectors"]
    assert (saved["source_id"], saved["target_id"]) == (
        body["ids"][c["client_id"]],
        body["ids"][s["client_id"]],
    )
    assert saved["data"]["arrows"] == "both"


async def test_every_style_is_kept_and_the_label_stripped(client, auth_headers, canvas):
    a, b = await _cards(client, auth_headers, canvas["id"])
    data = {
        "arrows": "none",
        "line": "dashed",
        "color": "teal",
        "label": "  blocks  ",
        "source_side": "right",
        "target_side": "left",
    }

    body = await _save(
        client, auth_headers, canvas["id"], connectors={"create": [line(a, b, data=data)]}
    )

    assert body["connectors"][0]["data"] == {**data, "label": "blocks"}


@pytest.mark.parametrize(
    "data",
    [
        {"label": "x" * 101},
        {"arrows": "start"},
        {"line": "dotted"},
        {"color": "#ff0000"},
        {"source_side": "middle"},
        {"weight": 3},
    ],
    ids=["long label", "arrows", "line", "hex color", "side", "unknown field"],
)
async def test_data_outside_the_schema_is_refused(client, auth_headers, canvas, data):
    a, b = await _cards(client, auth_headers, canvas["id"])

    r = await _post(
        client, auth_headers, canvas["id"], connectors={"create": [line(a, b, data=data)]}
    )

    assert r.status_code == 422, r.text
    assert (await _content(client, auth_headers, canvas["id"]))["connectors"] == []


async def test_a_label_of_100_characters_fits(client, auth_headers, canvas):
    a, b = await _cards(client, auth_headers, canvas["id"])

    body = await _save(
        client,
        auth_headers,
        canvas["id"],
        connectors={"create": [line(a, b, data={"label": "x" * 100})]},
    )

    assert body["connectors"][0]["data"]["label"] == "x" * 100


async def test_each_end_is_given_once(client, auth_headers, canvas):
    a, b = await _cards(client, auth_headers, canvas["id"])
    c = (await _content(client, auth_headers, canvas["id"]))["items"][0]["client_id"]
    twice = {**line(a, b), "source_client_id": c}
    none = {"client_id": str(uuid.uuid4()), "target_id": b}

    for bad in (twice, none):
        r = await _post(client, auth_headers, canvas["id"], connectors={"create": [bad]})
        assert r.status_code == 422, r.text


async def test_both_ends_on_one_item_is_refused(client, auth_headers, canvas):
    a, _ = await _cards(client, auth_headers, canvas["id"])
    c = (await _content(client, auth_headers, canvas["id"]))["items"][0]["client_id"]

    for bad in (line(a, a), line(a, c)):
        r = await _post(client, auth_headers, canvas["id"], connectors={"create": [bad]})
        assert r.status_code == 422, r.text
    assert (await _content(client, auth_headers, canvas["id"]))["connectors"] == []


async def test_an_end_on_another_canvas_or_users_canvas_is_never_linked(
    client, auth_headers, other_auth_headers, canvas
):
    """Both ends are items of this canvas (#248): an id or client_id of an
    item elsewhere, the user's own or someone else's, is not there, so the
    line is dropped and the rest of the batch saved."""
    a, b = await _cards(client, auth_headers, canvas["id"])
    mine = await _canvas(client, auth_headers, name="Mine too")
    [elsewhere] = await _cards(client, auth_headers, mine["id"], count=1)
    elsewhere_client_id = (await _content(client, auth_headers, mine["id"]))["items"][0][
        "client_id"
    ]
    theirs = await _canvas(client, other_auth_headers, name="Theirs")
    [foreign] = await _cards(client, other_auth_headers, theirs["id"], count=1)
    bad = [
        line(a, elsewhere),
        line(elsewhere_client_id, b),
        line(a, foreign),
        line(foreign, b),
        line(a, 999999),
        line(a, str(uuid.uuid4())),
    ]
    good = line(a, b)

    body = await _save(client, auth_headers, canvas["id"], connectors={"create": [*bad, good]})

    assert body["dropped_connectors"] == [c["client_id"] for c in bad]
    assert list(body["connector_ids"]) == [good["client_id"]]
    assert [c["client_id"] for c in body["connectors"]] == [good["client_id"]]
    assert [
        c["client_id"] for c in (await _content(client, auth_headers, canvas["id"]))["connectors"]
    ] == [good["client_id"]]
    assert (await _content(client, auth_headers, mine["id"]))["connectors"] == []
    assert (await _content(client, other_auth_headers, theirs["id"]))["connectors"] == []


async def test_a_line_to_an_item_deleted_in_the_same_batch_is_dropped(client, auth_headers, canvas):
    a, b = await _cards(client, auth_headers, canvas["id"])
    c = line(a, b)

    body = await _save(client, auth_headers, canvas["id"], {"delete": [b]}, {"create": [c]})

    assert body["dropped_connectors"] == [c["client_id"]]
    assert body["connectors"] == []


async def test_a_repeated_create_returns_the_connector(client, auth_headers, canvas):
    a, b = await _cards(client, auth_headers, canvas["id"])
    c = line(a, b)
    first = await _save(client, auth_headers, canvas["id"], connectors={"create": [c]})
    updated_at = (await _content(client, auth_headers, canvas["id"]))["canvas"]["updated_at"]

    again = await _save(client, auth_headers, canvas["id"], connectors={"create": [c]})

    assert again == first
    content = await _content(client, auth_headers, canvas["id"])
    assert len(content["connectors"]) == 1
    assert content["canvas"]["updated_at"] == updated_at


async def test_a_client_id_reused_for_other_ends_is_refused(client, auth_headers, canvas):
    a, b, c = await _cards(client, auth_headers, canvas["id"], count=3)
    first = line(a, b)
    await _save(client, auth_headers, canvas["id"], connectors={"create": [first]})

    r = await _post(
        client,
        auth_headers,
        canvas["id"],
        connectors={"create": [{**line(a, c), "client_id": first["client_id"]}]},
    )

    assert r.status_code == 409, r.text
    assert r.json()["error"]["code"] == "client_id_taken"


async def test_an_update_replaces_the_data_and_skips_ids_not_on_the_canvas(
    client, auth_headers, other_auth_headers, canvas
):
    a, b = await _cards(client, auth_headers, canvas["id"])
    saved = await _save(
        client,
        auth_headers,
        canvas["id"],
        connectors={"create": [line(a, b, data={"label": "old", "color": "red"})]},
    )
    connector_id = saved["connectors"][0]["id"]
    theirs = await _canvas(client, other_auth_headers, name="Theirs")
    x, y = await _cards(client, other_auth_headers, theirs["id"])
    foreign_id = (
        await _save(client, other_auth_headers, theirs["id"], connectors={"create": [line(x, y)]})
    )["connectors"][0]["id"]

    body = await _save(
        client,
        auth_headers,
        canvas["id"],
        connectors={
            "update": [
                {"id": connector_id, "data": {"line": "dashed"}},
                {"id": foreign_id, "data": {"label": "hacked"}},
                {"id": 999999, "data": {}},
            ]
        },
    )

    assert body["skipped_connectors"] == [foreign_id, 999999]
    assert body["connectors"][0]["data"] == {**DEFAULT_DATA, "line": "dashed"}
    [theirs_now] = (await _content(client, other_auth_headers, theirs["id"]))["connectors"]
    assert theirs_now["data"]["label"] == ""


async def test_an_update_without_data_is_refused(client, auth_headers, canvas):
    a, b = await _cards(client, auth_headers, canvas["id"])
    saved = await _save(client, auth_headers, canvas["id"], connectors={"create": [line(a, b)]})

    r = await _post(
        client,
        auth_headers,
        canvas["id"],
        connectors={"update": [{"id": saved["connectors"][0]["id"], "source_id": b}]},
    )

    assert r.status_code == 422, r.text


async def test_a_delete_removes_the_connector_and_ignores_others(
    client, auth_headers, other_auth_headers, canvas
):
    a, b = await _cards(client, auth_headers, canvas["id"])
    saved = await _save(client, auth_headers, canvas["id"], connectors={"create": [line(a, b)]})
    theirs = await _canvas(client, other_auth_headers, name="Theirs")
    x, y = await _cards(client, other_auth_headers, theirs["id"])
    foreign_id = (
        await _save(client, other_auth_headers, theirs["id"], connectors={"create": [line(x, y)]})
    )["connectors"][0]["id"]

    await _save(
        client,
        auth_headers,
        canvas["id"],
        connectors={"delete": [saved["connectors"][0]["id"], foreign_id, 999999]},
    )

    assert (await _content(client, auth_headers, canvas["id"]))["connectors"] == []
    assert len((await _content(client, other_auth_headers, theirs["id"]))["connectors"]) == 1


async def test_lines_go_with_their_item_their_task_and_their_canvas(
    client, auth_headers, canvas, db_engine
):
    a, b, c = await _cards(client, auth_headers, canvas["id"], count=3)
    await _save(
        client,
        auth_headers,
        canvas["id"],
        connectors={"create": [line(a, b), line(b, c), line(a, c)]},
    )
    task_of_c = next(
        i["task_id"]
        for i in (await _content(client, auth_headers, canvas["id"]))["items"]
        if i["id"] == c
    )

    await _save(client, auth_headers, canvas["id"], {"delete": [b]})
    left = (await _content(client, auth_headers, canvas["id"]))["connectors"]
    assert [(x["source_id"], x["target_id"]) for x in left] == [(a, c)]

    assert (await client.delete(f"{TASKS}/{task_of_c}", headers=auth_headers)).status_code == 204
    assert (await _content(client, auth_headers, canvas["id"]))["connectors"] == []

    await _save(
        client,
        auth_headers,
        canvas["id"],
        connectors={"create": [line(a, await _cards_one(client, auth_headers, canvas["id"]))]},
    )
    assert (await client.delete(f"{URL}/{canvas['id']}", headers=auth_headers)).status_code == 204
    async with db_engine.connect() as conn:
        assert await conn.scalar(text("SELECT count(*) FROM canvas_connectors")) == 0


async def _cards_one(client, headers, canvas_id) -> int:
    t = await _task(client, headers, "one more")
    c = card(t["id"], x=900)
    return (await _save(client, headers, canvas_id, {"create": [c]}))["ids"][c["client_id"]]


async def test_a_card_taken_off_and_put_back_keeps_a_new_line(client, auth_headers, canvas):
    """An undo of a removal, merged into one batch: the card's delete goes
    first, its new copy and a line to it after."""
    t = await _task(client, auth_headers)
    [other] = await _cards(client, auth_headers, canvas["id"], count=1)
    c = card(t["id"])
    first_id = (await _save(client, auth_headers, canvas["id"], {"create": [c]}))["ids"][
        c["client_id"]
    ]
    again = card(t["id"])
    link = line(other, again["client_id"])

    body = await _save(
        client,
        auth_headers,
        canvas["id"],
        {"delete": [first_id], "create": [again]},
        {"create": [link]},
    )

    assert body["connectors"][0]["target_id"] == body["ids"][again["client_id"]]


async def test_a_connector_deleted_and_created_again_in_one_batch(client, auth_headers, canvas):
    a, b = await _cards(client, auth_headers, canvas["id"])
    c = line(a, b)
    first = (await _save(client, auth_headers, canvas["id"], connectors={"create": [c]}))[
        "connectors"
    ][0]["id"]

    body = await _save(
        client, auth_headers, canvas["id"], connectors={"delete": [first], "create": [c]}
    )

    assert body["connector_ids"][c["client_id"]] != first
    assert len((await _content(client, auth_headers, canvas["id"]))["connectors"]) == 1


async def test_2000_connectors_fit_and_the_2001st_is_refused(
    client, auth_headers, canvas, db_engine
):
    a, b = await _cards(client, auth_headers, canvas["id"])
    async with db_engine.begin() as conn:
        await conn.execute(
            text(
                "INSERT INTO canvas_connectors (canvas_id, client_id, source_id, target_id, data)"
                " SELECT :canvas, gen_random_uuid(), :a, :b, '{}'"
                " FROM generate_series(1, :count)"
            ),
            {"canvas": canvas["id"], "a": a, "b": b, "count": CONNECTORS_MAX - 1},
        )

    full = await _post(client, auth_headers, canvas["id"], connectors={"create": [line(b, a)]})
    assert full.status_code == 200, full.text
    over = await _post(client, auth_headers, canvas["id"], connectors={"create": [line(a, b)]})
    assert over.status_code == 409, over.text
    assert over.json()["error"]["code"] == "canvas_connectors_limit"


async def test_a_duplicate_copies_the_lines_between_the_copies(client, auth_headers, canvas):
    a, b = await _cards(client, auth_headers, canvas["id"])
    await _save(
        client,
        auth_headers,
        canvas["id"],
        connectors={"create": [line(a, b, data={"label": "next"})]},
    )

    copy = (await client.post(f"{URL}/{canvas['id']}/duplicate", headers=auth_headers)).json()

    content = await _content(client, auth_headers, copy["id"])
    ids = {i["id"] for i in content["items"]}
    [copied] = content["connectors"]
    assert {copied["source_id"], copied["target_id"]} == ids
    assert copied["data"]["label"] == "next"


async def test_a_line_to_a_card_not_shown_is_not_shown(
    client, auth_headers, other_auth_headers, canvas, db_engine
):
    """A card of a foreign task written past the API is shown nowhere, so
    neither is a line to it, nor can a batch link it."""
    [own] = await _cards(client, auth_headers, canvas["id"], count=1)
    foreign = await _task(client, other_auth_headers, "secret")
    foreign_client_id = uuid.uuid4()
    async with db_engine.begin() as conn:
        foreign_item = await conn.scalar(
            text(
                "INSERT INTO canvas_items (canvas_id, kind, task_id, client_id,"
                " x, y, width, height, z, data)"
                " VALUES (:c, 'task', :t, :cid, 0, 0, 240, 96, 0, '{}') RETURNING id"
            ),
            {"c": canvas["id"], "t": foreign["id"], "cid": foreign_client_id},
        )
        await conn.execute(
            text(
                "INSERT INTO canvas_connectors (canvas_id, client_id, source_id, target_id, data)"
                " VALUES (:c, gen_random_uuid(), :a, :b, '{}')"
            ),
            {"c": canvas["id"], "a": own, "b": foreign_item},
        )

    assert (await _content(client, auth_headers, canvas["id"]))["connectors"] == []
    attempt = line(own, str(foreign_client_id))
    body = await _save(client, auth_headers, canvas["id"], connectors={"create": [attempt]})
    assert body["dropped_connectors"] == [attempt["client_id"]]


async def test_connectors_do_not_change_tasks(client, auth_headers, canvas):
    a, b = await _cards(client, auth_headers, canvas["id"])
    before = (await _content(client, auth_headers, canvas["id"]))["tasks"]

    await _save(client, auth_headers, canvas["id"], connectors={"create": [line(a, b)]})

    assert (await _content(client, auth_headers, canvas["id"]))["tasks"] == before


async def test_an_empty_connectors_part_changes_nothing(client, auth_headers, canvas):
    updated_at = (await _content(client, auth_headers, canvas["id"]))["canvas"]["updated_at"]

    body = await _save(client, auth_headers, canvas["id"], connectors={})

    assert body["connectors"] == []
    assert (await _content(client, auth_headers, canvas["id"]))["canvas"][
        "updated_at"
    ] == updated_at
