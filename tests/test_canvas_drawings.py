"""Drawings on a canvas (#224, docs/canvas/spec.md 6.6 and 8.2): items of
kind drawing, one pencil stroke each: its points relative to the item's x
and y, a thickness and a color, checked like a shape's data."""

import uuid

import pytest

from tests.test_canvas_changes import _content, _post
from tests.test_canvas_connectors import line
from tests.test_canvas_project_sections import _project
from tests.test_canvas_sections import section
from tests.test_canvas_shapes import shape
from tests.test_canvases import URL, _canvas, _task, card

POINTS = [[0, 0], [50.5, 20], [100, 40]]


def drawing(**extra) -> dict:
    return {
        "kind": "drawing",
        "client_id": str(uuid.uuid4()),
        "x": 40,
        "y": 60,
        "width": 100,
        "height": 40,
        "data": {"points": POINTS},
        **extra,
    }


@pytest.fixture
async def canvas(client, auth_headers):
    return await _canvas(client, auth_headers)


async def _save(client, headers, canvas_id, **items) -> dict:
    r = await _post(client, headers, canvas_id, **items)
    assert r.status_code == 200, r.text
    return r.json()


async def test_a_drawing_is_created_with_its_data_and_read_back(client, auth_headers, canvas):
    d = drawing(data={"points": POINTS, "size": "l", "color": "red"}, z=7)

    body = await _save(client, auth_headers, canvas["id"], create=[d])

    item = body["items"][0]
    assert (item["kind"], item["task_id"], item["project_id"], item["parent_id"]) == (
        "drawing",
        None,
        None,
        None,
    )
    assert item["data"] == {"points": POINTS, "size": "l", "color": "red"}
    assert (item["x"], item["y"], item["width"], item["height"], item["z"]) == (40, 60, 100, 40, 7)
    assert (await _content(client, auth_headers, canvas["id"]))["items"] == [item]


async def test_a_drawing_gets_its_defaults(client, auth_headers, canvas):
    body = await _save(client, auth_headers, canvas["id"], create=[drawing()])
    assert body["items"][0]["data"] == {"points": POINTS, "size": "m", "color": "default"}


async def test_points_keep_one_decimal(client, auth_headers, canvas):
    d = drawing(data={"points": [[0.04, 1.26], [99.95, 39.94]]})

    body = await _save(client, auth_headers, canvas["id"], create=[d])

    assert body["items"][0]["data"]["points"] == [[0.0, 1.3], [100.0, 39.9]]


async def test_a_point_on_the_edge_stays_in_after_rounding(client, auth_headers, canvas):
    # 99.96 rounds to 100.0, past a width of 99.96; -0.04 rounds to 0.
    d = drawing(width=99.96, height=40, data={"points": [[-0.04, 0], [99.96, 39.96]]})

    body = await _save(client, auth_headers, canvas["id"], create=[d])

    assert body["items"][0]["data"]["points"] == [[0.0, 0.0], [100.0, 40.0]]


@pytest.mark.parametrize("size", ["s", "m", "l"])
async def test_every_thickness_is_taken(client, auth_headers, canvas, size):
    d = drawing(data={"points": POINTS, "size": size})
    body = await _save(client, auth_headers, canvas["id"], create=[d])
    assert body["items"][0]["data"]["size"] == size


async def test_a_dot_and_a_stroke_of_2000_points_are_taken(client, auth_headers, canvas):
    dot = drawing(width=4, height=4, data={"points": [[2, 2], [2, 2]]})
    # The farthest points a box can hold, written out at full length: the
    # most bytes 2000 points can take, still under the 64 KB of data.
    far = 999_999.9
    many = [[far if i % 2 else 0, far] for i in range(2000)]
    long = drawing(width=1_000_000, height=1_000_000, data={"points": many, "color": "violet"})

    body = await _save(client, auth_headers, canvas["id"], create=[dot, long])

    by_id = {i["client_id"]: i for i in body["items"]}
    assert by_id[dot["client_id"]]["data"]["points"] == [[2, 2], [2, 2]]
    assert len(by_id[long["client_id"]]["data"]["points"]) == 2000


@pytest.mark.parametrize(
    "change",
    [
        {"data": {}},
        {"data": {"points": [[1, 1]]}},
        {"data": {"points": [[0, 0]] * 2001}},
        {"data": {"points": [[0, 0], [1]]}},
        {"data": {"points": [[0, 0], [1, 2, 3]]}},
        {"data": {"points": [[0, 0], [-1, 2]]}},
        {"data": {"points": [[0, 0], [101, 2]]}},
        {"data": {"points": [[0, 0], [2, 41]]}},
        {"data": {"points": [[0, 0], ["NaN", 2]]}},
        {"data": {"points": [[0, 0], [None, 2]]}},
        {"data": {"points": POINTS, "size": "xl"}},
        {"data": {"points": POINTS, "color": "teal"}},
        {"data": {"points": POINTS, "color": "#000"}},
        {"data": {"points": POINTS, "text": "hi"}},
        {"width": 0},
        {"height": -1},
        {"task_id": 1},
        {"project_id": 1},
    ],
)
async def test_create_rejects_an_invalid_drawing(client, auth_headers, canvas, change):
    r = await _post(client, auth_headers, canvas["id"], create=[{**drawing(), **change}])
    assert r.status_code == 422, r.text
    assert (await _content(client, auth_headers, canvas["id"]))["items"] == []


async def test_a_drawing_changes_by_update(client, auth_headers, canvas):
    d = drawing()
    ids = (await _save(client, auth_headers, canvas["id"], create=[d]))["ids"]

    body = await _save(
        client,
        auth_headers,
        canvas["id"],
        update=[{"id": ids[d["client_id"]], "x": -500, "data": {"points": POINTS, "size": "s"}}],
    )

    item = body["items"][0]
    # Data is replaced whole; what is left out takes its default.
    assert item["data"] == {"points": POINTS, "size": "s", "color": "default"}
    assert item["x"] == -500


@pytest.mark.parametrize(
    "change",
    [
        {"width": 99},
        {"height": 39},
        {"data": {"points": [[0, 0], [200, 0]]}},
        {"data": {"points": POINTS, "size": "xl"}},
        {"data": {"text": "a"}},
        {"data": {"points": [[0, 0]]}},
    ],
)
async def test_an_update_that_does_not_fit_a_drawing_is_422(client, auth_headers, canvas, change):
    saved = (await _save(client, auth_headers, canvas["id"], create=[drawing()]))["items"][0]

    r = await _post(
        client, auth_headers, canvas["id"], update=[{"id": saved["id"], "x": 99, **change}]
    )

    assert r.status_code == 422, r.text
    assert (await _content(client, auth_headers, canvas["id"]))["items"] == [saved]


async def test_drawing_data_on_a_shape_is_422(client, auth_headers, canvas):
    saved = (await _save(client, auth_headers, canvas["id"], create=[shape()]))["items"][0]

    r = await _post(
        client,
        auth_headers,
        canvas["id"],
        update=[{"id": saved["id"], "data": {"points": POINTS}}],
    )

    assert r.status_code == 422, r.text


async def test_drawings_lie_in_sections_project_ones_too(client, auth_headers, canvas):
    project = await _project(client, auth_headers)
    plain = section()
    of_project = section(project_id=project["id"], x=1000)
    a = drawing(parent_client_id=plain["client_id"])
    b = drawing(parent_client_id=of_project["client_id"])

    body = await _save(client, auth_headers, canvas["id"], create=[plain, of_project, a, b])

    ids = body["ids"]
    parents = {i["client_id"]: i["parent_id"] for i in body["items"]}
    assert parents[a["client_id"]] == ids[plain["client_id"]]
    assert parents[b["client_id"]] == ids[of_project["client_id"]]


async def test_a_drawing_cannot_hold_items(client, auth_headers, canvas):
    d = drawing()
    t = await _task(client, auth_headers)

    r = await _post(
        client,
        auth_headers,
        canvas["id"],
        create=[d, card(t["id"], parent_client_id=d["client_id"])],
    )

    assert r.status_code == 422, r.text


async def test_a_repeated_drawing_creates_nothing_new(client, auth_headers, canvas):
    d = drawing()
    first = await _save(client, auth_headers, canvas["id"], create=[d])

    again = await _save(client, auth_headers, canvas["id"], create=[d])

    assert again["items"] == first["items"]
    assert len((await _content(client, auth_headers, canvas["id"]))["items"]) == 1


async def test_an_erased_drawing_takes_its_lines(client, auth_headers, canvas):
    d, s = drawing(), shape(x=400)
    r = await client.post(
        f"{URL}/{canvas['id']}/changes",
        json={
            "items": {"create": [d, s]},
            "connectors": {"create": [line(d["client_id"], s["client_id"])]},
        },
        headers=auth_headers,
    )
    assert r.status_code == 200, r.text
    ids = r.json()["ids"]

    await _save(client, auth_headers, canvas["id"], delete=[ids[d["client_id"]]])

    content = await _content(client, auth_headers, canvas["id"])
    assert [i["kind"] for i in content["items"]] == ["shape"]
    assert content["connectors"] == []


async def test_a_duplicate_copies_drawings(client, auth_headers, canvas):
    await _save(client, auth_headers, canvas["id"], create=[drawing()])

    r = await client.post(f"{URL}/{canvas['id']}/duplicate", headers=auth_headers)

    assert r.status_code == 201, r.text
    copy = await _content(client, auth_headers, r.json()["id"])
    assert [(i["kind"], i["data"]) for i in copy["items"]] == [
        ("drawing", {"points": POINTS, "size": "m", "color": "default"})
    ]


async def test_the_list_preview_shows_drawings(client, auth_headers, canvas):
    await _save(client, auth_headers, canvas["id"], create=[drawing()])

    r = await client.get(URL, headers=auth_headers)

    listed = next(c for c in r.json() if c["id"] == canvas["id"])
    assert listed["preview"] == [{"kind": "drawing", "x": 40, "y": 60, "width": 100, "height": 40}]
