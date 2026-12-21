"""Shapes on a canvas (#223, docs/canvas/spec.md 6.6): items of kind shape
(rectangle, rounded rectangle, ellipse, diamond) with a fill, a border and
text inside, their data checked like a note's."""

import uuid

import pytest

from tests.test_canvas_changes import _content, _post
from tests.test_canvas_connectors import line
from tests.test_canvas_notes import note
from tests.test_canvas_project_sections import _project
from tests.test_canvas_sections import section
from tests.test_canvases import URL, _canvas, _task, card

SHAPE_DEFAULTS = {"shape": "rectangle", "fill": "blue", "border": "default", "text": ""}


def shape(**extra) -> dict:
    return {
        "kind": "shape",
        "client_id": str(uuid.uuid4()),
        "x": 40,
        "y": 60,
        "width": 160,
        "height": 100,
        "data": {"shape": "ellipse", "text": "Start"},
        **extra,
    }


@pytest.fixture
async def canvas(client, auth_headers):
    return await _canvas(client, auth_headers)


async def _save(client, headers, canvas_id, **items) -> dict:
    r = await _post(client, headers, canvas_id, **items)
    assert r.status_code == 200, r.text
    return r.json()


async def test_a_shape_is_created_with_its_data_and_read_back(client, auth_headers, canvas):
    s = shape(
        data={"shape": "diamond", "fill": "green", "border": "red", "text": "Ready?\nYes"},
        z=4,
    )

    body = await _save(client, auth_headers, canvas["id"], create=[s])

    item = body["items"][0]
    assert (item["kind"], item["task_id"], item["project_id"], item["parent_id"]) == (
        "shape",
        None,
        None,
        None,
    )
    assert item["data"] == {
        "shape": "diamond",
        "fill": "green",
        "border": "red",
        "text": "Ready?\nYes",
    }
    assert (item["x"], item["y"], item["width"], item["height"], item["z"]) == (
        40,
        60,
        160,
        100,
        4,
    )
    assert (await _content(client, auth_headers, canvas["id"]))["items"] == [item]


async def test_a_shape_gets_its_defaults(client, auth_headers, canvas):
    body = await _save(client, auth_headers, canvas["id"], create=[shape(data={})])
    assert body["items"][0]["data"] == SHAPE_DEFAULTS


async def test_a_shape_without_data_gets_its_defaults(client, auth_headers, canvas):
    s = shape()
    del s["data"]
    body = await _save(client, auth_headers, canvas["id"], create=[s])
    assert body["items"][0]["data"] == SHAPE_DEFAULTS


@pytest.mark.parametrize("kind", ["rectangle", "rounded", "ellipse", "diamond"])
async def test_every_kind_of_shape_is_taken(client, auth_headers, canvas, kind):
    body = await _save(client, auth_headers, canvas["id"], create=[shape(data={"shape": kind})])
    assert body["items"][0]["data"]["shape"] == kind


async def test_a_shape_may_have_no_fill_and_no_border(client, auth_headers, canvas):
    body = await _save(
        client,
        auth_headers,
        canvas["id"],
        create=[shape(data={"fill": "none", "border": "none", "text": "Just words"})],
    )
    assert body["items"][0]["data"] == {
        "shape": "rectangle",
        "fill": "none",
        "border": "none",
        "text": "Just words",
    }


async def test_a_shape_of_2000_characters_and_the_smallest_size_is_taken(
    client, auth_headers, canvas
):
    body = await _save(
        client,
        auth_headers,
        canvas["id"],
        create=[shape(width=24, height=24, data={"text": "я" * 2000})],
    )
    item = body["items"][0]
    assert (item["width"], item["height"], len(item["data"]["text"])) == (24, 24, 2000)


@pytest.mark.parametrize(
    "change",
    [
        {"data": {"text": "x" * 2001}},
        {"data": {"shape": "triangle"}},
        {"data": {"shape": None}},
        {"data": {"fill": "default"}},
        {"data": {"fill": "#ff0000"}},
        {"data": {"border": "teal"}},
        {"data": {"text": None}},
        {"data": {"color": "blue"}},
        {"width": 23},
        {"height": 23},
        {"width": 0},
        {"width": 1_000_001},
        {"task_id": 1},
        {"project_id": 1},
    ],
)
async def test_create_rejects_an_invalid_shape(client, auth_headers, canvas, change):
    r = await _post(client, auth_headers, canvas["id"], create=[{**shape(), **change}])
    assert r.status_code == 422, r.text
    assert (await _content(client, auth_headers, canvas["id"]))["items"] == []


async def test_a_shape_changes_by_update(client, auth_headers, canvas):
    s = shape()
    ids = (await _save(client, auth_headers, canvas["id"], create=[s]))["ids"]

    body = await _save(
        client,
        auth_headers,
        canvas["id"],
        update=[
            {
                "id": ids[s["client_id"]],
                "data": {"shape": "rounded", "fill": "none", "text": "Done"},
                "width": 300,
                "height": 24,
            }
        ],
    )

    item = body["items"][0]
    # Data is replaced whole; what is left out takes its default.
    assert item["data"] == {
        "shape": "rounded",
        "fill": "none",
        "border": "default",
        "text": "Done",
    }
    assert (item["width"], item["height"]) == (300, 24)


@pytest.mark.parametrize(
    "change",
    [
        {"width": 23},
        {"height": 10},
        {"data": {"shape": "star"}},
        {"data": {"text": "a", "color": "yellow"}},
        {"data": {"name": "Ideas"}},
        {"data": {"text": "x" * 2001}},
    ],
)
async def test_an_update_that_does_not_fit_a_shape_is_422(client, auth_headers, canvas, change):
    saved = (await _save(client, auth_headers, canvas["id"], create=[shape()]))["items"][0]

    r = await _post(
        client, auth_headers, canvas["id"], update=[{"id": saved["id"], "x": 99, **change}]
    )

    assert r.status_code == 422, r.text
    assert (await _content(client, auth_headers, canvas["id"]))["items"] == [saved]


async def test_shape_data_on_a_note_is_422(client, auth_headers, canvas):
    saved = (await _save(client, auth_headers, canvas["id"], create=[note()]))["items"][0]

    r = await _post(
        client,
        auth_headers,
        canvas["id"],
        update=[{"id": saved["id"], "data": {"shape": "ellipse", "text": "a"}}],
    )

    assert r.status_code == 422, r.text


async def test_shapes_lie_in_sections_project_ones_too(client, auth_headers, canvas):
    project = await _project(client, auth_headers)
    plain = section()
    of_project = section(project_id=project["id"], x=1000)
    a = shape(parent_client_id=plain["client_id"])
    b = shape(parent_client_id=of_project["client_id"])

    body = await _save(client, auth_headers, canvas["id"], create=[plain, of_project, a, b])

    ids = body["ids"]
    parents = {i["client_id"]: i["parent_id"] for i in body["items"]}
    assert parents[a["client_id"]] == ids[plain["client_id"]]
    assert parents[b["client_id"]] == ids[of_project["client_id"]]


async def test_a_shape_cannot_hold_items(client, auth_headers, canvas):
    s = shape()
    t = await _task(client, auth_headers)

    r = await _post(
        client,
        auth_headers,
        canvas["id"],
        create=[s, card(t["id"], parent_client_id=s["client_id"])],
    )

    assert r.status_code == 422, r.text


async def test_a_repeated_shape_creates_nothing_new(client, auth_headers, canvas):
    s = shape()
    first = await _save(client, auth_headers, canvas["id"], create=[s])

    again = await _save(client, auth_headers, canvas["id"], create=[s])

    assert again["items"] == first["items"]
    assert len((await _content(client, auth_headers, canvas["id"]))["items"]) == 1


async def test_lines_join_shapes(client, auth_headers, canvas):
    a, b = shape(), shape(x=400, data={"shape": "diamond"})

    r = await client.post(
        f"{URL}/{canvas['id']}/changes",
        json={
            "items": {"create": [a, b]},
            "connectors": {"create": [line(a["client_id"], b["client_id"])]},
        },
        headers=auth_headers,
    )

    assert r.status_code == 200, r.text
    ids = r.json()["ids"]
    content = await _content(client, auth_headers, canvas["id"])
    assert [(c["source_id"], c["target_id"]) for c in content["connectors"]] == [
        (ids[a["client_id"]], ids[b["client_id"]])
    ]


async def test_a_duplicate_copies_shapes(client, auth_headers, canvas):
    await _save(client, auth_headers, canvas["id"], create=[shape()])

    r = await client.post(f"{URL}/{canvas['id']}/duplicate", headers=auth_headers)

    assert r.status_code == 201, r.text
    copy = await _content(client, auth_headers, r.json()["id"])
    assert [(i["kind"], i["data"]) for i in copy["items"]] == [
        ("shape", {**SHAPE_DEFAULTS, "shape": "ellipse", "text": "Start"})
    ]


async def test_the_list_preview_shows_shapes(client, auth_headers, canvas):
    await _save(client, auth_headers, canvas["id"], create=[shape()])

    r = await client.get(URL, headers=auth_headers)

    listed = next(c for c in r.json() if c["id"] == canvas["id"])
    assert listed["preview"] == [{"kind": "shape", "x": 40, "y": 60, "width": 160, "height": 100}]
