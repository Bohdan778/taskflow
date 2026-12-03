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
