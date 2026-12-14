"""Descriptions of tasks, habits, events and projects are at most
DESCRIPTION_MAX characters (#253): the API refuses a longer one with 422,
and the database holds the same limit for writes that skip the API."""

import pytest

LIMIT = 5000
START = "2026-12-20T10:00:00Z"
END = "2026-12-20T11:00:00Z"

# (collection URL, body without the description, status of a create)
RESOURCES = {
    "task": ("/api/v1/tasks", {"title": "T"}, 200),
    "habit": ("/api/v1/habits", {"name": "H"}, 201),
    "event": ("/api/v1/schedule", {"title": "E", "start_time": START, "end_time": END}, 201),
    "project": ("/api/v1/projects", {"name": "P"}, 201),
}


async def _create(client, headers, kind: str, description: str | None):
    url, body, _ = RESOURCES[kind]
    return await client.post(url, json={**body, "description": description}, headers=headers)


def _refused_description(r) -> None:
    assert r.status_code == 422, r.text
    error = r.json()["error"]
    assert error["code"] == "validation_error"
    assert any(d["loc"][:2] == ["body", "description"] for d in error["details"]), error


@pytest.mark.parametrize("kind", RESOURCES)
async def test_description_at_the_limit_is_saved(client, auth_headers, kind):
    r = await _create(client, auth_headers, kind, "d" * LIMIT)

    assert r.status_code == RESOURCES[kind][2], r.text
    assert r.json()["description"] == "d" * LIMIT


@pytest.mark.parametrize("kind", RESOURCES)
async def test_description_over_the_limit_is_refused(client, auth_headers, kind):
    _refused_description(await _create(client, auth_headers, kind, "d" * (LIMIT + 1)))


@pytest.mark.parametrize("kind", RESOURCES)
async def test_limit_counts_characters_not_bytes(client, auth_headers, kind):
    r = await _create(client, auth_headers, kind, "🙂" * LIMIT)
    assert r.status_code == RESOURCES[kind][2], r.text

    _refused_description(await _create(client, auth_headers, kind, "🙂" * (LIMIT + 1)))


@pytest.mark.parametrize("kind", RESOURCES)
async def test_update_over_the_limit_is_refused(client, auth_headers, kind):
    created = (await _create(client, auth_headers, kind, "before")).json()
    url = f"{RESOURCES[kind][0]}/{created['id']}"

    _refused_description(
        await client.patch(url, json={"description": "d" * (LIMIT + 1)}, headers=auth_headers)
    )

    r = await client.patch(url, json={"description": "after"}, headers=auth_headers)
    assert r.status_code == 200, r.text
    assert r.json()["description"] == "after"


async def test_update_of_other_fields_keeps_a_description_at_the_limit(client, auth_headers):
    task = (await _create(client, auth_headers, "task", "d" * LIMIT)).json()
    url = f"/api/v1/tasks/{task['id']}"

    r = await client.patch(url, json={"title": "New"}, headers=auth_headers)
    assert r.status_code == 200, r.text
    assert r.json()["description"] == "d" * LIMIT

    r = await client.patch(url, json={"description": None}, headers=auth_headers)
    assert r.status_code == 200, r.text
    assert r.json()["description"] is None
