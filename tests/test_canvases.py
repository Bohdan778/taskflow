"""Canvases: list, create, read, rename, delete, duplicate (#215)."""

import uuid

import pytest
from sqlalchemy import text

from app.modules.canvases.schemas import CANVASES_MAX, PREVIEW_MAX

URL = "/api/v1/canvases"
TASKS = "/api/v1/tasks"


async def _canvas(client, headers, name="Plan", **extra) -> dict:
    r = await client.post(URL, json={"name": name, **extra}, headers=headers)
    assert r.status_code == 201, r.text
    return r.json()


async def _task(client, headers, title="t") -> dict:
    r = await client.post(TASKS, json={"title": title}, headers=headers)
    assert r.status_code == 200, r.text
    return r.json()


def card(task_id: int, **extra) -> dict:
    return {
        "kind": "task",
        "client_id": str(uuid.uuid4()),
        "task_id": task_id,
        "x": 0,
        "y": 0,
        "width": 240,
        "height": 96,
        **extra,
    }


async def _changes(client, headers, canvas_id, **items) -> dict:
    r = await client.post(f"{URL}/{canvas_id}/changes", json={"items": items}, headers=headers)
    assert r.status_code == 200, r.text
    return r.json()


async def test_create_returns_an_empty_canvas(client, auth_headers):
    c = await _canvas(client, auth_headers, name="  Launch  ", description="Q1")
    assert c["name"] == "Launch"
    assert c["description"] == "Q1"
    assert c["items_count"] == 0
    assert c["preview"] == []
    assert c["created_at"] and c["updated_at"]


@pytest.mark.parametrize(
    "body",
    [
        {"name": ""},
        {"name": "   "},
        {"name": "x" * 101},
        {},
        {"name": "ok", "description": "d" * 5001},
    ],
)
async def test_create_rejects_a_bad_name_or_description(client, auth_headers, body):
    r = await client.post(URL, json=body, headers=auth_headers)
    assert r.status_code == 422, r.text


async def test_name_of_100_characters_is_accepted(client, auth_headers):
    assert (await _canvas(client, auth_headers, name="x" * 100))["name"] == "x" * 100


async def test_list_shows_last_changed_first_with_count_and_preview(client, auth_headers):
    first = await _canvas(client, auth_headers, name="First")
    second = await _canvas(client, auth_headers, name="Second")
    task = await _task(client, auth_headers)
    await _changes(client, auth_headers, first["id"], create=[card(task["id"], x=10, y=20)])

    r = await client.get(URL, headers=auth_headers)

    assert r.status_code == 200, r.text
    canvases = r.json()
    assert [c["id"] for c in canvases] == [first["id"], second["id"]]
    assert canvases[0]["items_count"] == 1
    assert canvases[0]["preview"] == [
        {"kind": "task", "x": 10.0, "y": 20.0, "width": 240.0, "height": 96.0}
    ]
    assert canvases[1]["items_count"] == 0


async def test_preview_holds_at_most_50_items_lowest_layers_first(client, auth_headers):
    c = await _canvas(client, auth_headers)
    tasks = [await _task(client, auth_headers, f"t{i}") for i in range(PREVIEW_MAX + 2)]
    await _changes(
        client,
        auth_headers,
        c["id"],
        create=[card(t["id"], z=len(tasks) - i, x=i) for i, t in enumerate(tasks)],
    )

    listed = (await client.get(URL, headers=auth_headers)).json()[0]

    assert listed["items_count"] == PREVIEW_MAX + 2
    assert len(listed["preview"]) == PREVIEW_MAX
    # Highest z (x=0, x=1) left out.
    assert sorted(p["x"] for p in listed["preview"]) == [
        float(i) for i in range(2, PREVIEW_MAX + 2)
    ]


async def test_get_returns_the_canvas_and_nothing_else_when_empty(client, auth_headers):
    c = await _canvas(client, auth_headers, description="d")
    r = await client.get(f"{URL}/{c['id']}", headers=auth_headers)
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["canvas"] == {
        k: c[k] for k in ("id", "name", "description", "created_at", "updated_at")
    }
    assert body["items"] == body["connectors"] == body["tasks"] == []
    assert "projects" not in body


async def test_patch_renames_and_clears_the_description(client, auth_headers):
    c = await _canvas(client, auth_headers, description="old")
    r = await client.patch(
        f"{URL}/{c['id']}", json={"name": " New ", "description": None}, headers=auth_headers
    )
    assert r.status_code == 200, r.text
    assert r.json()["name"] == "New"
    assert r.json()["description"] is None
    assert r.json()["updated_at"] > c["updated_at"]


async def test_patch_leaves_out_fields_not_sent(client, auth_headers):
    c = await _canvas(client, auth_headers, description="keep")
    r = await client.patch(f"{URL}/{c['id']}", json={"name": "Renamed"}, headers=auth_headers)
    assert r.json()["description"] == "keep"


@pytest.mark.parametrize("body", [{"name": None}, {"name": ""}, {"name": "x" * 101}])
async def test_patch_rejects_a_bad_name(client, auth_headers, body):
    c = await _canvas(client, auth_headers)
    r = await client.patch(f"{URL}/{c['id']}", json=body, headers=auth_headers)
    assert r.status_code == 422, r.text


async def test_delete_removes_the_canvas_and_its_items_but_not_the_tasks(
    client, auth_headers, db_engine
):
    c = await _canvas(client, auth_headers)
    task = await _task(client, auth_headers)
    await _changes(client, auth_headers, c["id"], create=[card(task["id"])])

    r = await client.delete(f"{URL}/{c['id']}", headers=auth_headers)

    assert r.status_code == 204, r.text
    assert (await client.get(f"{URL}/{c['id']}", headers=auth_headers)).status_code == 404
    assert (await client.get(f"{TASKS}/{task['id']}", headers=auth_headers)).status_code == 200
    async with db_engine.connect() as conn:
        assert await conn.scalar(text("SELECT count(*) FROM canvas_items")) == 0


async def test_missing_canvas_is_404_everywhere(client, auth_headers):
    for method, path, body in [
        ("GET", "/999999", None),
        ("PATCH", "/999999", {"name": "x"}),
        ("DELETE", "/999999", None),
        ("POST", "/999999/duplicate", None),
        ("POST", "/999999/changes", {"items": {}}),
    ]:
        r = await client.request(method, f"{URL}{path}", json=body, headers=auth_headers)
        assert r.status_code == 404, (method, path, r.text)
        assert r.json()["error"]["message"] == "Canvas not found"


async def test_the_101st_canvas_is_refused(client, auth_headers, user, db_engine):
    async with db_engine.begin() as conn:
        await conn.execute(
            text(
                "INSERT INTO canvases (user_id, name) "
                "SELECT :user, 'c' || n FROM generate_series(1, :count) AS n"
            ),
            {"user": user["id"], "count": CANVASES_MAX - 1},
        )
    last = await _canvas(client, auth_headers, name="Last")

    for r in (
        await client.post(URL, json={"name": "One more"}, headers=auth_headers),
        await client.post(f"{URL}/{last['id']}/duplicate", headers=auth_headers),
    ):
        assert r.status_code == 409, r.text
        assert r.json()["error"]["code"] == "canvas_limit"
    assert len((await client.get(URL, headers=auth_headers)).json()) == CANVASES_MAX


async def test_another_users_canvases_do_not_count_toward_the_limit(
    client, auth_headers, other_user, db_engine
):
    async with db_engine.begin() as conn:
        await conn.execute(
            text(
                "INSERT INTO canvases (user_id, name) "
                "SELECT :user, 'c' || n FROM generate_series(1, :count) AS n"
            ),
            {"user": other_user["id"], "count": CANVASES_MAX},
        )
    await _canvas(client, auth_headers)


async def test_duplicate_copies_the_items_under_new_ids(client, auth_headers, db_engine):
    c = await _canvas(client, auth_headers, name="Plan", description="d")
    tasks = [await _task(client, auth_headers, f"t{i}") for i in range(2)]
    cards = [card(t["id"], x=i * 300, z=i) for i, t in enumerate(tasks)]
    await _changes(client, auth_headers, c["id"], create=cards)

    r = await client.post(f"{URL}/{c['id']}/duplicate", headers=auth_headers)

    assert r.status_code == 201, r.text
    copy = r.json()
    assert copy["id"] != c["id"]
    assert copy["name"] == "Plan (copy)"
    assert copy["description"] == "d"
    assert copy["items_count"] == 2
    original = (await client.get(f"{URL}/{c['id']}", headers=auth_headers)).json()
    copied = (await client.get(f"{URL}/{copy['id']}", headers=auth_headers)).json()
    fields = ("client_id", "kind", "task_id", "x", "y", "width", "height", "z", "data")
    assert [{k: i[k] for k in fields} for i in copied["items"]] == [
        {k: i[k] for k in fields} for i in original["items"]
    ]
    assert not {i["id"] for i in copied["items"]} & {i["id"] for i in original["items"]}
    assert copied["tasks"] == original["tasks"]


async def test_duplicate_keeps_sections_and_connectors_with_their_copies(
    client, auth_headers, user, db_engine
):
    """Sections and connectors come with stages B; written here past the API,
    the copy must point at its own items, never the original's."""
    c = await _canvas(client, auth_headers)
    task = await _task(client, auth_headers)
    async with db_engine.begin() as conn:
        section = await conn.scalar(
            text(
                "INSERT INTO canvas_items (canvas_id, kind, client_id,"
                " x, y, width, height, z, data)"
                " VALUES (:c, 'section', :cid, 0, 0, 800, 600, 0, '{\"name\": \"S\"}') RETURNING id"
            ),
            {"c": c["id"], "cid": uuid.uuid4()},
        )
        inside = await conn.scalar(
            text(
                "INSERT INTO canvas_items (canvas_id, kind, task_id, client_id, parent_id,"
                " x, y, width, height, z, data)"
                " VALUES (:c, 'task', :t, :cid, :p, 10, 10, 240, 96, 1, '{}') RETURNING id"
            ),
            {"c": c["id"], "t": task["id"], "cid": uuid.uuid4(), "p": section},
        )
        await conn.execute(
            text(
                "INSERT INTO canvas_connectors (canvas_id, client_id, source_id, target_id, data)"
                ' VALUES (:c, :cid, :s, :t, \'{"arrow": "end"}\')'
            ),
            {"c": c["id"], "cid": uuid.uuid4(), "s": section, "t": inside},
        )

    copy = (await client.post(f"{URL}/{c['id']}/duplicate", headers=auth_headers)).json()

    body = (await client.get(f"{URL}/{copy['id']}", headers=auth_headers)).json()
    by_kind = {i["kind"]: i for i in body["items"]}
    assert by_kind["task"]["parent_id"] == by_kind["section"]["id"]
    assert by_kind["section"]["id"] != section
    [connector] = body["connectors"]
    assert (connector["source_id"], connector["target_id"]) == (
        by_kind["section"]["id"],
        by_kind["task"]["id"],
    )
    assert connector["data"] == {"arrow": "end"}


async def test_duplicate_name_stays_within_100_characters(client, auth_headers):
    c = await _canvas(client, auth_headers, name="x" * 100)
    copy = (await client.post(f"{URL}/{c['id']}/duplicate", headers=auth_headers)).json()
    assert copy["name"] == "x" * 93 + " (copy)"
