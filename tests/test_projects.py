"""Projects CRUD, archiving and data isolation (issue #7)."""

import pytest

URL = "/api/v1/projects"


async def make_project(client, headers, **fields):
    r = await client.post(URL, json={"name": "Work", **fields}, headers=headers)
    assert r.status_code == 201, r.text
    return r.json()


async def test_create_project_defaults(client, auth_headers):
    r = await client.post(URL, json={"name": "Work"}, headers=auth_headers)
    assert r.status_code == 201
    body = r.json()
    assert body["name"] == "Work"
    assert body["status"] == "active"
    assert body["color"] is None and body["description"] is None
    assert body["created_at"] and body["updated_at"]


async def test_create_project_requires_name(client, auth_headers):
    r = await client.post(URL, json={"description": "x"}, headers=auth_headers)
    assert r.status_code == 422


async def test_list_returns_only_own_projects(client, auth_headers, other_auth_headers):
    await make_project(client, auth_headers, name="A1")
    await make_project(client, auth_headers, name="A2")
    await make_project(client, other_auth_headers, name="B1")

    r = await client.get(URL, headers=auth_headers)
    assert r.status_code == 200
    assert [p["name"] for p in r.json()] == ["A1", "A2"]


async def test_other_users_project_is_404_and_unchanged(
    client, auth_headers, other_auth_headers
):
    project = await make_project(client, auth_headers, name="Mine")
    url = f"{URL}/{project['id']}"

    assert (await client.get(url, headers=other_auth_headers)).status_code == 404
    patch = await client.patch(url, json={"name": "Hacked"}, headers=other_auth_headers)
    assert patch.status_code == 404
    assert (await client.delete(url, headers=other_auth_headers)).status_code == 404

    own = await client.get(url, headers=auth_headers)
    assert own.status_code == 200
    assert own.json()["name"] == "Mine"


@pytest.mark.parametrize(
    "method,path",
    [
        ("GET", URL),
        ("POST", URL),
        ("GET", f"{URL}/1"),
        ("PATCH", f"{URL}/1"),
        ("DELETE", f"{URL}/1"),
    ],
)
async def test_projects_require_auth(client, method, path):
    r = await client.request(method, path, json={"name": "x"})
    assert r.status_code == 401


async def test_patch_updates_fields_and_updated_at(client, auth_headers):
    project = await make_project(client, auth_headers, description="old", color="red")
    r = await client.patch(
        f"{URL}/{project['id']}",
        json={"name": "Renamed", "color": "#00ff00"},
        headers=auth_headers,
    )
    assert r.status_code == 200
    body = r.json()
    assert body["name"] == "Renamed"
    assert body["color"] == "#00ff00"
    assert body["description"] == "old"  # not in the body: untouched
    assert body["updated_at"] > project["updated_at"]


@pytest.mark.parametrize(
    "payload",
    [{"name": None}, {"status": None}, {"status": "bogus"}],
)
async def test_patch_rejects_null_name_and_bad_status(client, auth_headers, payload):
    project = await make_project(client, auth_headers)
    r = await client.patch(f"{URL}/{project['id']}", json=payload, headers=auth_headers)
    assert r.status_code == 422


async def test_archive_and_unarchive_via_status(client, auth_headers):
    project = await make_project(client, auth_headers)
    url = f"{URL}/{project['id']}"

    r = await client.patch(url, json={"status": "archived"}, headers=auth_headers)
    assert r.status_code == 200 and r.json()["status"] == "archived"
    assert (await client.get(url, headers=auth_headers)).json()["status"] == "archived"
    listed = await client.get(URL, headers=auth_headers)
    assert [p["status"] for p in listed.json()] == ["archived"]

    r = await client.patch(url, json={"status": "active"}, headers=auth_headers)
    assert r.json()["status"] == "active"


async def test_get_missing_project_is_404(client, auth_headers):
    r = await client.get(f"{URL}/999999", headers=auth_headers)
    assert r.status_code == 404
    assert r.json()["error"]["code"] == "not_found"


async def test_delete_project_returns_204_and_removes_it(client, auth_headers):
    project = await make_project(client, auth_headers)
    url = f"{URL}/{project['id']}"
    assert (await client.delete(url, headers=auth_headers)).status_code == 204
    assert (await client.get(url, headers=auth_headers)).status_code == 404


# --- linking tasks to projects --------------------------------------------

TASKS = "/api/v1/tasks"


async def make_task(client, headers, **fields):
    return await client.post(TASKS, json={"title": "t", **fields}, headers=headers)


async def test_create_task_in_project(client, auth_headers):
    project = await make_project(client, auth_headers)
    r = await make_task(client, auth_headers, project_id=project["id"])
    assert r.status_code == 200, r.text
    assert r.json()["project_id"] == project["id"]
    got = await client.get(f"{TASKS}/{r.json()['id']}", headers=auth_headers)
    assert got.json()["project_id"] == project["id"]


async def test_task_without_project_has_null_project_id(client, auth_headers):
    r = await make_task(client, auth_headers)
    assert r.status_code == 200
    assert r.json()["project_id"] is None


async def test_create_task_in_other_users_project_is_404(
    client, auth_headers, other_auth_headers
):
    theirs = await make_project(client, other_auth_headers)
    r = await make_task(client, auth_headers, project_id=theirs["id"])
    assert r.status_code == 404
    assert (await client.get(TASKS, headers=auth_headers)).json() == []


async def test_create_task_in_missing_project_is_404(client, auth_headers):
    r = await make_task(client, auth_headers, project_id=999999)
    assert r.status_code == 404


async def test_patch_task_assigns_moves_and_detaches_project(client, auth_headers):
    p1 = await make_project(client, auth_headers, name="P1")
    p2 = await make_project(client, auth_headers, name="P2")
    task = (await make_task(client, auth_headers)).json()
    url = f"{TASKS}/{task['id']}"

    r = await client.patch(url, json={"project_id": p1["id"]}, headers=auth_headers)
    assert r.json()["project_id"] == p1["id"]
    r = await client.patch(url, json={"project_id": p2["id"]}, headers=auth_headers)
    assert r.json()["project_id"] == p2["id"]
    r = await client.patch(url, json={"project_id": None}, headers=auth_headers)
    assert r.status_code == 200
    assert r.json()["project_id"] is None
    # an unrelated patch must not touch project_id
    await client.patch(url, json={"project_id": p1["id"]}, headers=auth_headers)
    r = await client.patch(url, json={"title": "new"}, headers=auth_headers)
    assert r.json()["project_id"] == p1["id"]


async def test_patch_task_other_users_project_is_404_and_task_unchanged(
    client, auth_headers, other_auth_headers
):
    theirs = await make_project(client, other_auth_headers)
    task = (await make_task(client, auth_headers)).json()
    url = f"{TASKS}/{task['id']}"

    r = await client.patch(url, json={"project_id": theirs["id"]}, headers=auth_headers)
    assert r.status_code == 404
    assert (await client.get(url, headers=auth_headers)).json()["project_id"] is None


async def test_delete_project_keeps_tasks_and_nulls_project_id(client, auth_headers):
    doomed = await make_project(client, auth_headers, name="Doomed")
    kept = await make_project(client, auth_headers, name="Kept")
    t1 = (await make_task(client, auth_headers, project_id=doomed["id"])).json()
    t2 = (await make_task(client, auth_headers, project_id=doomed["id"])).json()
    t3 = (await make_task(client, auth_headers, project_id=kept["id"])).json()

    r = await client.delete(f"{URL}/{doomed['id']}", headers=auth_headers)
    assert r.status_code == 204

    for t in (t1, t2):
        got = await client.get(f"{TASKS}/{t['id']}", headers=auth_headers)
        assert got.status_code == 200
        assert got.json()["project_id"] is None
    got = await client.get(f"{TASKS}/{t3['id']}", headers=auth_headers)
    assert got.json()["project_id"] == kept["id"]


async def test_delete_project_does_not_touch_other_users_data(
    client, auth_headers, other_auth_headers
):
    mine = await make_project(client, auth_headers)
    theirs = await make_project(client, other_auth_headers)
    their_task = (
        await make_task(client, other_auth_headers, project_id=theirs["id"])
    ).json()

    await client.delete(f"{URL}/{mine['id']}", headers=auth_headers)

    own = await client.get(f"{URL}/{theirs['id']}", headers=other_auth_headers)
    assert own.status_code == 200
    got = await client.get(f"{TASKS}/{their_task['id']}", headers=other_auth_headers)
    assert got.json()["project_id"] == theirs["id"]


async def test_deleting_user_cascades_projects(client, user, db_engine):
    await make_project(client, user["headers"])
    async with db_engine.begin() as conn:
        await conn.exec_driver_sql(f"DELETE FROM users WHERE id = {int(user['id'])}")
        left = await conn.exec_driver_sql("SELECT count(*) FROM projects")
    assert left.scalar() == 0


# --- review fixes (PR #58) --------------------------------------------------


@pytest.mark.parametrize(
    "payload",
    [{"name": ""}, {"name": "x" * 101}, {"name": "ok", "color": "c" * 33}],
)
async def test_create_project_rejects_bad_lengths(client, auth_headers, payload):
    r = await client.post(URL, json=payload, headers=auth_headers)
    assert r.status_code == 422


@pytest.mark.parametrize(
    "payload", [{"name": ""}, {"name": "x" * 101}, {"color": "c" * 33}]
)
async def test_patch_project_rejects_bad_lengths(client, auth_headers, payload):
    project = await make_project(client, auth_headers)
    r = await client.patch(f"{URL}/{project['id']}", json=payload, headers=auth_headers)
    assert r.status_code == 422


async def test_max_length_values_are_accepted(client, auth_headers):
    r = await client.post(
        URL, json={"name": "x" * 100, "color": "c" * 32}, headers=auth_headers
    )
    assert r.status_code == 201


async def test_cannot_create_or_move_task_into_archived_project(client, auth_headers):
    project = await make_project(client, auth_headers)
    await client.patch(
        f"{URL}/{project['id']}", json={"status": "archived"}, headers=auth_headers
    )
    r = await make_task(client, auth_headers, project_id=project["id"])
    assert r.status_code == 409

    task = (await make_task(client, auth_headers)).json()
    r = await client.patch(
        f"{TASKS}/{task['id']}", json={"project_id": project["id"]}, headers=auth_headers
    )
    assert r.status_code == 409
    got = await client.get(f"{TASKS}/{task['id']}", headers=auth_headers)
    assert got.json()["project_id"] is None


async def test_list_projects_filters_by_status_and_paginates(client, auth_headers):
    for n in ("A", "B", "C"):
        await make_project(client, auth_headers, name=n)
    b = (await client.get(URL, headers=auth_headers)).json()[1]
    await client.patch(
        f"{URL}/{b['id']}", json={"status": "archived"}, headers=auth_headers
    )

    r = await client.get(URL, params={"status": "active"}, headers=auth_headers)
    assert [p["name"] for p in r.json()] == ["A", "C"]
    r = await client.get(URL, params={"status": "archived"}, headers=auth_headers)
    assert [p["name"] for p in r.json()] == ["B"]
    r = await client.get(URL, params={"limit": 1, "offset": 1}, headers=auth_headers)
    assert [p["name"] for p in r.json()] == ["B"]
    r = await client.get(URL, params={"limit": 0}, headers=auth_headers)
    assert r.status_code == 422
    r = await client.get(URL, params={"offset": 2**63}, headers=auth_headers)
    assert r.status_code == 422  # would overflow BIGINT in Postgres (500)


async def test_list_tasks_filters_by_project_id(client, auth_headers):
    p = await make_project(client, auth_headers)
    inside = (await make_task(client, auth_headers, project_id=p["id"])).json()
    await make_task(client, auth_headers)
    r = await client.get(TASKS, params={"project_id": p["id"]}, headers=auth_headers)
    assert [t["id"] for t in r.json()] == [inside["id"]]


BIG = 2**31


async def test_huge_project_id_is_422_not_500(client, auth_headers):
    for method in (client.get, client.delete):
        r = await method(f"{URL}/{BIG}", headers=auth_headers)
        assert r.status_code == 422
    r = await client.patch(f"{URL}/{BIG}", json={"name": "x"}, headers=auth_headers)
    assert r.status_code == 422
    r = await make_task(client, auth_headers, project_id=BIG)
    assert r.status_code == 422
    r = await client.get(TASKS, params={"project_id": BIG}, headers=auth_headers)
    assert r.status_code == 422
    task = (await make_task(client, auth_headers)).json()
    r = await client.patch(
        f"{TASKS}/{task['id']}", json={"project_id": BIG}, headers=auth_headers
    )
    assert r.status_code == 422


async def test_patch_task_resending_archived_project_is_allowed(client, auth_headers):
    project = await make_project(client, auth_headers)
    task = (await make_task(client, auth_headers, project_id=project["id"])).json()
    await client.patch(
        f"{URL}/{project['id']}", json={"status": "archived"}, headers=auth_headers
    )
    r = await client.patch(
        f"{TASKS}/{task['id']}",
        json={"project_id": project["id"], "title": "new"},
        headers=auth_headers,
    )
    assert r.status_code == 200, r.text
    assert r.json()["title"] == "new" and r.json()["project_id"] == project["id"]


async def test_blank_name_and_long_description_rejected_name_is_stripped(
    client, auth_headers
):
    r = await client.post(URL, json={"name": "   "}, headers=auth_headers)
    assert r.status_code == 422
    r = await client.post(
        URL, json={"name": "ok", "description": "d" * 5001}, headers=auth_headers
    )
    assert r.status_code == 422
    p = await make_project(client, auth_headers, name="  Home  ")
    assert p["name"] == "Home"
    r = await client.patch(f"{URL}/{p['id']}", json={"name": " "}, headers=auth_headers)
    assert r.status_code == 422


async def test_archiving_keeps_existing_tasks_linked(client, auth_headers):
    project = await make_project(client, auth_headers)
    task = (await make_task(client, auth_headers, project_id=project["id"])).json()
    await client.patch(
        f"{URL}/{project['id']}", json={"status": "archived"}, headers=auth_headers
    )
    got = await client.get(f"{TASKS}/{task['id']}", headers=auth_headers)
    assert got.json()["project_id"] == project["id"]
