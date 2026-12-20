"""Sections on a canvas (#218, docs/canvas/spec.md 6.3): items of kind
section, every item's parent, and the nesting rule (a section in a section,
never three deep)."""

import uuid

import pytest

from tests.test_canvas_changes import _content, _post
from tests.test_canvases import URL, _canvas, _task, card


def section(**extra) -> dict:
    return {
        "kind": "section",
        "client_id": str(uuid.uuid4()),
        "x": 0,
        "y": 0,
        "width": 600,
        "height": 400,
        "data": {"name": "Ideas"},
        **extra,
    }


@pytest.fixture
async def canvas(client, auth_headers):
    return await _canvas(client, auth_headers)


async def _save(client, headers, canvas_id, **items) -> dict:
    r = await _post(client, headers, canvas_id, **items)
    assert r.status_code == 200, r.text
    return r.json()


async def _one(client, headers, canvas_id, item) -> int:
    """Creates one item; its id."""
    return (await _save(client, headers, canvas_id, create=[item]))["ids"][item["client_id"]]


def _parents(content: dict) -> dict[str, str | None]:
    """Each item's client_id and its parent's client_id."""
    by_id = {i["id"]: i["client_id"] for i in content["items"]}
    return {i["client_id"]: by_id.get(i["parent_id"]) for i in content["items"]}


async def test_a_section_is_created_with_its_name_and_open(client, auth_headers, canvas):
    s = section(data={"name": "  Ideas  "}, z=-1)

    body = await _save(client, auth_headers, canvas["id"], create=[s])

    item = body["items"][0]
    assert (item["kind"], item["task_id"], item["project_id"], item["parent_id"]) == (
        "section",
        None,
        None,
        None,
    )
    assert item["data"] == {"name": "Ideas", "collapsed": False}
    assert (item["width"], item["height"], item["z"]) == (600, 400, -1)
    content = await _content(client, auth_headers, canvas["id"])
    assert content["items"] == [item]
    assert content["tasks"] == []


@pytest.mark.parametrize(
    "change",
    [
        {"width": 159},
        {"height": 95},
        {"data": {}},
        {"data": {"name": "   "}},
        {"data": {"name": "x" * 101}},
        {"data": {"name": "Ideas", "color": "red"}},
        {"data": {"name": "Ideas", "collapsed": "maybe"}},
        {"task_id": 1},
        {"project_id": 1},
        {"parent_id": 1, "parent_client_id": str(uuid.uuid4())},
    ],
)
async def test_create_rejects_an_invalid_section(client, auth_headers, canvas, change):
    r = await _post(client, auth_headers, canvas["id"], create=[{**section(), **change}])
    assert r.status_code == 422, r.text
    assert (await _content(client, auth_headers, canvas["id"]))["items"] == []


async def test_cards_go_into_a_section_created_in_the_same_batch(client, auth_headers, canvas):
    t1, t2 = await _task(client, auth_headers), await _task(client, auth_headers)
    s = section()
    c1 = card(t1["id"], parent_client_id=s["client_id"])
    c2 = card(t2["id"])

    body = await _save(client, auth_headers, canvas["id"], create=[c1, s, c2])

    content = await _content(client, auth_headers, canvas["id"])
    assert _parents(content) == {
        s["client_id"]: None,
        c1["client_id"]: s["client_id"],
        c2["client_id"]: None,
    }
    by_client = {i["client_id"]: i for i in body["items"]}
    assert by_client[c1["client_id"]]["parent_id"] == body["ids"][s["client_id"]]


async def test_a_section_drawn_around_cards_takes_them_in_one_batch(client, auth_headers, canvas):
    t1, t2 = await _task(client, auth_headers), await _task(client, auth_headers)
    c1, c2 = card(t1["id"]), card(t2["id"])
    ids = (await _save(client, auth_headers, canvas["id"], create=[c1, c2]))["ids"]
    s = section()

    body = await _save(
        client,
        auth_headers,
        canvas["id"],
        create=[s],
        update=[
            {"id": ids[c1["client_id"]], "parent_client_id": s["client_id"]},
            {"id": ids[c2["client_id"]], "parent_client_id": s["client_id"], "x": 40},
        ],
    )

    section_id = body["ids"][s["client_id"]]
    assert {i["client_id"]: i["parent_id"] for i in body["items"]} == {
        s["client_id"]: None,
        c1["client_id"]: section_id,
        c2["client_id"]: section_id,
    }


async def test_parent_id_works_too_and_null_takes_an_item_out(client, auth_headers, canvas):
    t = await _task(client, auth_headers)
    s = section()
    section_id = await _one(client, auth_headers, canvas["id"], s)
    c = card(t["id"], parent_id=section_id)
    card_id = (await _save(client, auth_headers, canvas["id"], create=[c]))["ids"][c["client_id"]]
    assert (
        _parents(await _content(client, auth_headers, canvas["id"]))[c["client_id"]]
        == (s["client_id"])
    )

    for out in ({"parent_id": None}, {"parent_client_id": None}):
        await _save(
            client, auth_headers, canvas["id"], update=[{"id": card_id, "parent_id": section_id}]
        )
        await _save(client, auth_headers, canvas["id"], update=[{"id": card_id, **out}])
        assert _parents(await _content(client, auth_headers, canvas["id"]))[c["client_id"]] is None


async def test_an_update_without_a_parent_field_keeps_the_parent(client, auth_headers, canvas):
    t = await _task(client, auth_headers)
    s = section()
    c = card(t["id"], parent_client_id=s["client_id"])
    ids = (await _save(client, auth_headers, canvas["id"], create=[s, c]))["ids"]

    await _save(client, auth_headers, canvas["id"], update=[{"id": ids[c["client_id"]], "x": 9}])

    assert (
        _parents(await _content(client, auth_headers, canvas["id"]))[c["client_id"]]
        == (s["client_id"])
    )


async def test_a_parent_not_on_the_canvas_leaves_the_item_in_none(client, auth_headers, canvas):
    """Deleted in another tab, or on another canvas: like the SET NULL of a
    removed section, so a stale batch is saved rather than failing forever."""
    t = await _task(client, auth_headers)
    other = await _canvas(client, auth_headers, "Other")
    s = section()
    elsewhere = (await _save(client, auth_headers, other["id"], create=[s]))["ids"][s["client_id"]]
    c1 = card(t["id"], parent_client_id=str(uuid.uuid4()))
    t2 = await _task(client, auth_headers)
    c2 = card(t2["id"], parent_id=elsewhere)

    await _save(client, auth_headers, canvas["id"], create=[c1, c2])

    assert set(_parents(await _content(client, auth_headers, canvas["id"])).values()) == {None}
    assert _parents(await _content(client, auth_headers, other["id"])) == {s["client_id"]: None}


async def test_only_a_section_can_hold_items(client, auth_headers, canvas):
    t1, t2 = await _task(client, auth_headers), await _task(client, auth_headers)
    c1 = card(t1["id"])
    await _save(client, auth_headers, canvas["id"], create=[c1])

    r = await _post(
        client,
        auth_headers,
        canvas["id"],
        create=[card(t2["id"], parent_client_id=c1["client_id"])],
    )

    assert r.status_code == 422, r.text
    assert "section" in r.json()["error"]["message"]
    assert len((await _content(client, auth_headers, canvas["id"]))["items"]) == 1


async def test_a_section_cannot_lie_in_itself(client, auth_headers, canvas):
    s = section()
    section_id = await _one(client, auth_headers, canvas["id"], s)

    r = await _post(
        client, auth_headers, canvas["id"], update=[{"id": section_id, "parent_id": section_id}]
    )

    assert r.status_code == 422, r.text


async def test_a_section_in_a_section_is_fine_and_holds_cards(client, auth_headers, canvas):
    t = await _task(client, auth_headers)
    outer = section()
    inner = section(parent_client_id=outer["client_id"])
    c = card(t["id"], parent_client_id=inner["client_id"])

    await _save(client, auth_headers, canvas["id"], create=[outer, inner, c])

    assert _parents(await _content(client, auth_headers, canvas["id"])) == {
        outer["client_id"]: None,
        inner["client_id"]: outer["client_id"],
        c["client_id"]: inner["client_id"],
    }


async def test_a_third_level_is_422_whichever_way_it_is_made(client, auth_headers, canvas):
    outer, inner = section(), section()
    inner["parent_client_id"] = outer["client_id"]
    lone = section()
    ids = (await _save(client, auth_headers, canvas["id"], create=[outer, inner, lone]))["ids"]
    before = await _content(client, auth_headers, canvas["id"])

    # A section into the inner one.
    into_inner = await _post(
        client,
        auth_headers,
        canvas["id"],
        update=[{"id": ids[lone["client_id"]], "parent_client_id": inner["client_id"]}],
    )
    # The section that holds a section into another one.
    holder_into_lone = await _post(
        client,
        auth_headers,
        canvas["id"],
        update=[{"id": ids[outer["client_id"]], "parent_client_id": lone["client_id"]}],
    )
    # A new section with a parent of a parent.
    new_deep = await _post(
        client, auth_headers, canvas["id"], create=[section(parent_client_id=inner["client_id"])]
    )

    # A code of its own: the client can tell a stale nesting (another tab
    # nested meanwhile) from other 422s and put it right.
    for r in (into_inner, holder_into_lone, new_deep):
        assert r.status_code == 422, r.text
        assert r.json()["error"]["code"] == "section_nesting"
        assert "two" in r.json()["error"]["message"]
    assert await _content(client, auth_headers, canvas["id"]) == before


async def test_a_cycle_of_two_sections_is_422(client, auth_headers, canvas):
    a, b = section(), section()
    ids = (await _save(client, auth_headers, canvas["id"], create=[a, b]))["ids"]

    r = await _post(
        client,
        auth_headers,
        canvas["id"],
        update=[
            {"id": ids[a["client_id"]], "parent_client_id": b["client_id"]},
            {"id": ids[b["client_id"]], "parent_client_id": a["client_id"]},
        ],
    )

    assert r.status_code == 422, r.text
    assert r.json()["error"]["code"] == "section_nesting"


async def test_the_nesting_is_judged_after_the_whole_batch(client, auth_headers, canvas):
    """Taking the inner section out and putting the outer one in another, in
    one batch: valid at the end, whatever the order of the updates."""
    outer, inner, other = section(), section(), section()
    inner["parent_client_id"] = outer["client_id"]
    ids = (await _save(client, auth_headers, canvas["id"], create=[outer, inner, other]))["ids"]

    await _save(
        client,
        auth_headers,
        canvas["id"],
        update=[
            {"id": ids[outer["client_id"]], "parent_client_id": other["client_id"]},
            {"id": ids[inner["client_id"]], "parent_client_id": None},
        ],
    )

    assert _parents(await _content(client, auth_headers, canvas["id"])) == {
        outer["client_id"]: other["client_id"],
        inner["client_id"]: None,
        other["client_id"]: None,
    }


async def test_rename_collapse_and_resize(client, auth_headers, canvas):
    s = section()
    section_id = await _one(client, auth_headers, canvas["id"], s)

    body = await _save(
        client,
        auth_headers,
        canvas["id"],
        update=[
            {
                "id": section_id,
                "data": {"name": " Done ", "collapsed": True},
                "width": 160,
                "height": 96,
            }
        ],
    )

    item = body["items"][0]
    assert item["data"] == {"name": "Done", "collapsed": True}
    assert (item["width"], item["height"]) == (160, 96)


@pytest.mark.parametrize(
    "change",
    [
        {"width": 159},
        {"height": 95},
        {"data": {"name": ""}},
        {"data": {"collapsed": True}},
        {"data": {"name": "a", "project": 1}},
    ],
)
async def test_an_update_that_does_not_fit_a_section_is_422(client, auth_headers, canvas, change):
    s = section()
    section_id = await _one(client, auth_headers, canvas["id"], s)

    r = await _post(client, auth_headers, canvas["id"], update=[{"id": section_id, **change}])

    assert r.status_code == 422, r.text


async def test_removing_a_section_leaves_its_contents_on_the_canvas(client, auth_headers, canvas):
    t = await _task(client, auth_headers)
    outer = section()
    inner = section(parent_client_id=outer["client_id"])
    c = card(t["id"], parent_client_id=outer["client_id"])
    ids = (await _save(client, auth_headers, canvas["id"], create=[outer, inner, c]))["ids"]

    await _save(client, auth_headers, canvas["id"], delete=[ids[outer["client_id"]]])

    content = await _content(client, auth_headers, canvas["id"])
    assert _parents(content) == {inner["client_id"]: None, c["client_id"]: None}
    assert [x["title"] for x in content["tasks"]] == [t["title"]]


async def test_a_section_removed_with_its_contents_leaves_the_tasks(client, auth_headers, canvas):
    t = await _task(client, auth_headers)
    s = section()
    c = card(t["id"], parent_client_id=s["client_id"])
    ids = (await _save(client, auth_headers, canvas["id"], create=[s, c]))["ids"]

    await _save(client, auth_headers, canvas["id"], delete=list(ids.values()))

    assert (await _content(client, auth_headers, canvas["id"]))["items"] == []
    assert (await client.get(f"/api/v1/tasks/{t['id']}", headers=auth_headers)).status_code == 200


async def test_a_repeated_batch_with_a_section_creates_nothing_new(client, auth_headers, canvas):
    t = await _task(client, auth_headers)
    s = section()
    batch = {"create": [s, card(t["id"], parent_client_id=s["client_id"])]}
    first = await _save(client, auth_headers, canvas["id"], **batch)

    again = await _save(client, auth_headers, canvas["id"], **batch)

    assert again == first
    assert len((await _content(client, auth_headers, canvas["id"]))["items"]) == 2


async def test_a_client_id_of_a_card_reused_for_a_section_is_409(client, auth_headers, canvas):
    t = await _task(client, auth_headers)
    c = card(t["id"])
    await _save(client, auth_headers, canvas["id"], create=[c])

    r = await _post(client, auth_headers, canvas["id"], create=[section(client_id=c["client_id"])])

    assert r.status_code == 409, r.text
    assert r.json()["error"]["code"] == "client_id_taken"


async def test_a_duplicate_keeps_the_nesting(client, auth_headers, canvas):
    t = await _task(client, auth_headers)
    outer = section()
    inner = section(parent_client_id=outer["client_id"])
    c = card(t["id"], parent_client_id=inner["client_id"])
    await _save(client, auth_headers, canvas["id"], create=[outer, inner, c])

    r = await client.post(f"{URL}/{canvas['id']}/duplicate", headers=auth_headers)

    assert r.status_code == 201, r.text
    assert _parents(await _content(client, auth_headers, r.json()["id"])) == _parents(
        await _content(client, auth_headers, canvas["id"])
    )
