"""Notes and text on a canvas (#222, docs/canvas/spec.md 6.4 and 6.6):
items of kind note and text, with their data checked like a section's."""

import uuid

import pytest

from tests.test_canvas_changes import _content, _post
from tests.test_canvas_connectors import line
from tests.test_canvas_project_sections import _project
from tests.test_canvas_sections import section
from tests.test_canvases import URL, _canvas, _task, card

NOTE_DEFAULTS = {"text": "", "color": "yellow"}
TEXT_DEFAULTS = {"text": "", "size": "m", "bold": False, "color": "default"}


def note(**extra) -> dict:
    return {
        "kind": "note",
        "client_id": str(uuid.uuid4()),
        "x": 10,
        "y": 20,
        "width": 160,
        "height": 96,
        "data": {"text": "Ask Artem about API limits"},
        **extra,
    }


def text(**extra) -> dict:
    return {
        "kind": "text",
        "client_id": str(uuid.uuid4()),
        "x": 0,
        "y": 0,
        "width": 220,
        "height": 32,
        "data": {"text": "Launch"},
        **extra,
    }


@pytest.fixture
async def canvas(client, auth_headers):
    return await _canvas(client, auth_headers)


async def _save(client, headers, canvas_id, **items) -> dict:
    r = await _post(client, headers, canvas_id, **items)
    assert r.status_code == 200, r.text
    return r.json()


async def test_a_note_is_created_with_its_text_and_read_back(client, auth_headers, canvas):
    n = note(data={"text": "Line one\nLine two", "color": "blue"}, z=3)

    body = await _save(client, auth_headers, canvas["id"], create=[n])

    item = body["items"][0]
    assert (item["kind"], item["task_id"], item["project_id"], item["parent_id"]) == (
        "note",
        None,
        None,
        None,
    )
    # Line breaks and the text's own spaces are kept: a note is free text.
    assert item["data"] == {"text": "Line one\nLine two", "color": "blue"}
    assert (item["x"], item["y"], item["width"], item["height"], item["z"]) == (
        10,
        20,
        160,
        96,
        3,
    )
    assert (await _content(client, auth_headers, canvas["id"]))["items"] == [item]


async def test_a_note_and_a_text_get_their_defaults(client, auth_headers, canvas):
    body = await _save(
        client,
        auth_headers,
        canvas["id"],
        create=[note(data={}), text(data={})],
    )

    data = {i["kind"]: i["data"] for i in body["items"]}
    assert data == {"note": NOTE_DEFAULTS, "text": TEXT_DEFAULTS}


async def test_a_text_keeps_its_size_bold_and_color(client, auth_headers, canvas):
    t = text(data={"text": "Stage C", "size": "xl", "bold": True, "color": "violet"})

    body = await _save(client, auth_headers, canvas["id"], create=[t])

    assert body["items"][0]["data"] == {
        "text": "Stage C",
        "size": "xl",
        "bold": True,
        "color": "violet",
    }


async def test_a_note_of_2000_characters_is_taken(client, auth_headers, canvas):
    body = await _save(client, auth_headers, canvas["id"], create=[note(data={"text": "я" * 2000})])
    assert len(body["items"][0]["data"]["text"]) == 2000


@pytest.mark.parametrize(
    "change",
    [
        {"data": {"text": "x" * 2001}},
        {"data": {"text": "a", "color": "default"}},
        {"data": {"text": "a", "color": "#ff0000"}},
        {"data": {"text": "a", "size": "m"}},
        {"data": {"text": None}},
        {"width": 481},
        {"width": 39},
        {"height": 39},
        {"task_id": 1},
        {"project_id": 1},
    ],
)
async def test_create_rejects_an_invalid_note(client, auth_headers, canvas, change):
    r = await _post(client, auth_headers, canvas["id"], create=[{**note(), **change}])
    assert r.status_code == 422, r.text
    assert (await _content(client, auth_headers, canvas["id"]))["items"] == []


@pytest.mark.parametrize(
    "change",
    [
        {"data": {"text": "x" * 2001}},
        {"data": {"text": "a", "size": "xxl"}},
        {"data": {"text": "a", "bold": "yes"}},
        {"data": {"text": "a", "color": "yellow-ish"}},
        {"data": {"text": "a", "font": "serif"}},
        {"width": 0},
        {"task_id": 1},
        {"project_id": 1},
    ],
)
async def test_create_rejects_an_invalid_text(client, auth_headers, canvas, change):
    r = await _post(client, auth_headers, canvas["id"], create=[{**text(), **change}])
    assert r.status_code == 422, r.text


async def test_text_color_and_size_change_by_update(client, auth_headers, canvas):
    n, t = note(), text()
    ids = (await _save(client, auth_headers, canvas["id"], create=[n, t]))["ids"]

    body = await _save(
        client,
        auth_headers,
        canvas["id"],
        update=[
            {
                "id": ids[n["client_id"]],
                "data": {"text": "New text", "color": "green"},
                "width": 480,
                "height": 140,
            },
            {"id": ids[t["client_id"]], "data": {"text": "Bigger", "size": "l", "bold": True}},
        ],
    )

    by_kind = {i["kind"]: i for i in body["items"]}
    assert by_kind["note"]["data"] == {"text": "New text", "color": "green"}
    assert (by_kind["note"]["width"], by_kind["note"]["height"]) == (480, 140)
    # Data is replaced whole; what is left out takes its default.
    assert by_kind["text"]["data"] == {
        "text": "Bigger",
        "size": "l",
        "bold": True,
        "color": "default",
    }


@pytest.mark.parametrize(
    "change",
    [
        {"width": 481},
        {"data": {"text": "a", "color": "default"}},
        {"data": {"text": "a", "size": "m"}},
        {"data": {"name": "Ideas"}},
        {"data": {"text": "x" * 2001}},
    ],
)
async def test_an_update_that_does_not_fit_a_note_is_422(client, auth_headers, canvas, change):
    n = note()
    saved = (await _save(client, auth_headers, canvas["id"], create=[n]))["items"][0]

    r = await _post(
        client, auth_headers, canvas["id"], update=[{"id": saved["id"], "x": 99, **change}]
    )

    assert r.status_code == 422, r.text
    assert (await _content(client, auth_headers, canvas["id"]))["items"] == [saved]


@pytest.mark.parametrize(
    "change",
    [
        {"data": {"text": "a", "color": "yellow-ish"}},
        {"data": {"text": "a", "size": "huge"}},
        {"data": {"name": "Ideas"}},
    ],
)
async def test_an_update_that_does_not_fit_a_text_is_422(client, auth_headers, canvas, change):
    saved = (await _save(client, auth_headers, canvas["id"], create=[text()]))["items"][0]

    r = await _post(client, auth_headers, canvas["id"], update=[{"id": saved["id"], **change}])

    assert r.status_code == 422, r.text


async def test_notes_and_text_lie_in_sections_project_ones_too(client, auth_headers, canvas):
    project = await _project(client, auth_headers)
    plain = section()
    of_project = section(project_id=project["id"], x=1000)
    n = note(parent_client_id=plain["client_id"])
    t = text(parent_client_id=of_project["client_id"])

    body = await _save(client, auth_headers, canvas["id"], create=[plain, of_project, n, t])

    ids = body["ids"]
    parents = {i["client_id"]: i["parent_id"] for i in body["items"]}
    assert parents[n["client_id"]] == ids[plain["client_id"]]
    assert parents[t["client_id"]] == ids[of_project["client_id"]]


async def test_a_note_cannot_hold_items(client, auth_headers, canvas):
    n = note()
    t = await _task(client, auth_headers)

    r = await _post(
        client,
        auth_headers,
        canvas["id"],
        create=[n, card(t["id"], parent_client_id=n["client_id"])],
    )

    assert r.status_code == 422, r.text


async def test_a_repeated_note_creates_nothing_new(client, auth_headers, canvas):
    n = note()
    first = await _save(client, auth_headers, canvas["id"], create=[n])

    again = await _save(client, auth_headers, canvas["id"], create=[n])

    assert again["items"] == first["items"]
    assert len((await _content(client, auth_headers, canvas["id"]))["items"]) == 1


async def test_a_client_id_of_a_card_reused_for_a_note_is_409(client, auth_headers, canvas):
    t = await _task(client, auth_headers)
    c = card(t["id"])
    await _save(client, auth_headers, canvas["id"], create=[c])

    r = await _post(client, auth_headers, canvas["id"], create=[note(client_id=c["client_id"])])

    assert r.status_code == 409, r.text


async def test_a_note_turned_into_a_card_keeps_its_line_in_one_batch(client, auth_headers, canvas):
    """Convert to task (spec 6.4): the note goes, a card of the new task
    takes its place and the note's line is made again to the card."""
    n, other = note(), text(x=500)
    body = await _save(client, auth_headers, canvas["id"], create=[n, other])
    ids = body["ids"]
    r = await client.post(
        f"{URL}/{canvas['id']}/changes",
        json={"connectors": {"create": [line(ids[n["client_id"]], ids[other["client_id"]])]}},
        headers=auth_headers,
    )
    assert r.status_code == 200, r.text
    task = await _task(client, auth_headers, "Ask Artem about API limits")
    new_card = card(task["id"], x=10, y=20)

    r = await client.post(
        f"{URL}/{canvas['id']}/changes",
        json={
            "items": {"delete": [ids[n["client_id"]]], "create": [new_card]},
            "connectors": {
                "create": [
                    line(new_card["client_id"], ids[other["client_id"]], data={"color": "red"})
                ]
            },
        },
        headers=auth_headers,
    )

    assert r.status_code == 200, r.text
    content = await _content(client, auth_headers, canvas["id"])
    assert sorted(i["kind"] for i in content["items"]) == ["task", "text"]
    card_id = r.json()["ids"][new_card["client_id"]]
    assert [
        (c["source_id"], c["target_id"], c["data"]["color"]) for c in content["connectors"]
    ] == [(card_id, ids[other["client_id"]], "red")]


async def test_a_duplicate_copies_notes_and_text(client, auth_headers, canvas):
    await _save(client, auth_headers, canvas["id"], create=[note(), text()])

    r = await client.post(f"{URL}/{canvas['id']}/duplicate", headers=auth_headers)

    assert r.status_code == 201, r.text
    copy = await _content(client, auth_headers, r.json()["id"])
    assert sorted((i["kind"], i["data"]["text"]) for i in copy["items"]) == [
        ("note", "Ask Artem about API limits"),
        ("text", "Launch"),
    ]


async def test_the_list_preview_shows_notes(client, auth_headers, canvas):
    await _save(client, auth_headers, canvas["id"], create=[note()])

    r = await client.get(URL, headers=auth_headers)

    listed = next(c for c in r.json() if c["id"] == canvas["id"])
    assert listed["items_count"] == 1
    assert listed["preview"] == [{"kind": "note", "x": 10, "y": 20, "width": 160, "height": 96}]
