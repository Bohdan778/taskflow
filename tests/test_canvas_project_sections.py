"""Project sections on a canvas (#219, docs/canvas/spec.md 6.5): a section
with project_id. Its name follows the project's, so a plain section keeps
the project's last name when the project is deleted. The canvas never
changes a task's project itself: the client does that with PATCH /tasks."""

import pytest
from sqlalchemy import text

from tests.locks import run_after_commit_of
from tests.test_canvas_changes import _content, _post
from tests.test_canvas_sections import _one, _save, section
from tests.test_canvases import TASKS, URL, _canvas, _task, card

PROJECTS = "/api/v1/projects"


async def _project(client, headers, name="Backend", **extra) -> dict:
    r = await client.post(PROJECTS, json={"name": name, **extra}, headers=headers)
    assert r.status_code == 201, r.text
    return r.json()


@pytest.fixture
async def canvas(client, auth_headers):
    return await _canvas(client, auth_headers)


def _item(content: dict, item_id: int) -> dict:
    return next(i for i in content["items"] if i["id"] == item_id)


async def test_a_project_section_takes_the_projects_name(client, auth_headers, canvas):
    p = await _project(client, auth_headers, "Backend")
    s = section(project_id=p["id"], data={"name": "anything"})

    body = await _save(client, auth_headers, canvas["id"], create=[s])

    item = body["items"][0]
    assert (item["kind"], item["project_id"]) == ("section", p["id"])
    assert item["data"] == {"name": "Backend", "collapsed": False}
    assert (await _content(client, auth_headers, canvas["id"]))["items"] == [item]


async def test_a_section_of_an_archived_project_can_be_made(client, auth_headers, canvas):
    p = await _project(client, auth_headers, status="archived")

    r = await _post(client, auth_headers, canvas["id"], create=[section(project_id=p["id"])])

    assert r.status_code == 200, r.text


@pytest.mark.parametrize("project_id", [999999, "foreign"])
async def test_a_project_not_yours_is_404(
    client, auth_headers, other_auth_headers, canvas, project_id
):
    if project_id == "foreign":
        project_id = (await _project(client, other_auth_headers))["id"]

    r = await _post(client, auth_headers, canvas["id"], create=[section(project_id=project_id)])

    assert r.status_code == 404, r.text
    assert r.json()["error"]["code"] == "project_not_found"
    assert (await _content(client, auth_headers, canvas["id"]))["items"] == []


async def test_project_id_is_only_for_sections(client, auth_headers, canvas):
    p = await _project(client, auth_headers)
    t = await _task(client, auth_headers)

    r = await _post(client, auth_headers, canvas["id"], create=[card(t["id"], project_id=p["id"])])

    assert r.status_code == 422, r.text


async def test_an_update_cannot_change_the_project(client, auth_headers, canvas):
    p = await _project(client, auth_headers)
    s_id = await _one(client, auth_headers, canvas["id"], section())

    r = await _post(
        client, auth_headers, canvas["id"], update=[{"id": s_id, "project_id": p["id"]}]
    )

    assert r.status_code == 422, r.text


async def test_a_project_section_keeps_the_projects_name_when_data_changes(
    client, auth_headers, canvas
):
    p = await _project(client, auth_headers, "Backend")
    s_id = await _one(client, auth_headers, canvas["id"], section(project_id=p["id"]))

    body = await _save(
        client,
        auth_headers,
        canvas["id"],
        update=[{"id": s_id, "data": {"name": "Other", "collapsed": True}}],
    )

    assert body["items"][0]["data"] == {"name": "Backend", "collapsed": True}


async def test_renaming_the_project_renames_its_sections(client, auth_headers, canvas):
    p = await _project(client, auth_headers, "Backend")
    other = await _project(client, auth_headers, "Frontend")
    s_id = await _one(client, auth_headers, canvas["id"], section(project_id=p["id"]))
    o_id = await _one(client, auth_headers, canvas["id"], section(project_id=other["id"]))
    plain_id = await _one(client, auth_headers, canvas["id"], section(data={"name": "Backend"}))
    second = await _canvas(client, auth_headers, name="Second")
    s2_id = await _one(
        client, auth_headers, second["id"], section(project_id=p["id"], data={"name": "x"})
    )

    r = await client.patch(f"{PROJECTS}/{p['id']}", json={"name": "API"}, headers=auth_headers)

    assert r.status_code == 200, r.text
    content = await _content(client, auth_headers, canvas["id"])
    assert _item(content, s_id)["data"] == {"name": "API", "collapsed": False}
    assert _item(content, o_id)["data"]["name"] == "Frontend"
    assert _item(content, plain_id)["data"]["name"] == "Backend"
    second_content = await _content(client, auth_headers, second["id"])
    assert _item(second_content, s2_id)["data"]["name"] == "API"


async def test_a_deleted_project_leaves_a_plain_section_with_its_last_name(
    client, auth_headers, canvas
):
    p = await _project(client, auth_headers, "Backend")
    s_id = await _one(client, auth_headers, canvas["id"], section(project_id=p["id"]))
    await client.patch(f"{PROJECTS}/{p['id']}", json={"name": "API"}, headers=auth_headers)

    r = await client.delete(f"{PROJECTS}/{p['id']}", headers=auth_headers)

    assert r.status_code == 204, r.text
    item = _item(await _content(client, auth_headers, canvas["id"]), s_id)
    assert (item["project_id"], item["data"]["name"]) == (None, "API")


async def test_a_card_taken_out_of_a_project_section_keeps_its_project(
    client, auth_headers, canvas
):
    p = await _project(client, auth_headers)
    r = await client.post(TASKS, json={"title": "t", "project_id": p["id"]}, headers=auth_headers)
    t = r.json()
    s = section(project_id=p["id"])
    c = card(t["id"], parent_client_id=s["client_id"])
    body = await _save(client, auth_headers, canvas["id"], create=[s, c])

    await _save(
        client,
        auth_headers,
        canvas["id"],
        update=[{"id": body["ids"][c["client_id"]], "parent_id": None, "x": 2000}],
    )

    task = (await client.get(f"{TASKS}/{t['id']}", headers=auth_headers)).json()
    assert task["project_id"] == p["id"]


async def test_a_duplicate_keeps_the_project_sections(client, auth_headers, canvas):
    p = await _project(client, auth_headers)
    await _one(client, auth_headers, canvas["id"], section(project_id=p["id"]))

    r = await client.post(f"{URL}/{canvas['id']}/duplicate", headers=auth_headers)

    copy = await _content(client, auth_headers, r.json()["id"])
    assert [i["project_id"] for i in copy["items"]] == [p["id"]]


async def test_a_section_made_during_a_rename_gets_the_new_name(
    client, auth_headers, canvas, db_engine
):
    """The batch waits for the rename (FOR SHARE against its row lock), so
    it reads the new name; the rename's UPDATE of the sections could not see
    the section the batch was adding."""
    p = await _project(client, auth_headers, "Backend")
    async with db_engine.connect() as conn:
        await conn.execute(text("UPDATE projects SET name = 'API' WHERE id = :id"), {"id": p["id"]})
        r = await run_after_commit_of(
            conn, _post(client, auth_headers, canvas["id"], create=[section(project_id=p["id"])])
        )
    assert r.status_code == 200, r.text
    assert r.json()["items"][0]["data"]["name"] == "API"


async def test_a_section_of_a_project_being_deleted_is_404(client, auth_headers, canvas, db_engine):
    p = await _project(client, auth_headers)
    async with db_engine.connect() as conn:
        await conn.execute(text("DELETE FROM projects WHERE id = :id"), {"id": p["id"]})
        r = await run_after_commit_of(
            conn, _post(client, auth_headers, canvas["id"], create=[section(project_id=p["id"])])
        )
    assert r.status_code == 404, r.text
    assert (await _content(client, auth_headers, canvas["id"]))["items"] == []
