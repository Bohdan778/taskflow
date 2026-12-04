TASK = {"title": "Write tests", "due_at": "2030-01-15T12:00:00Z", "priority": 2}


async def test_task_crud_flow(client, auth_headers):
    created = await client.post("/api/v1/tasks", json=TASK, headers=auth_headers)
    assert created.status_code == 200
    task = created.json()
    assert task["title"] == "Write tests"
    assert task["status"] == "todo"

    listed = await client.get("/api/v1/tasks", headers=auth_headers)
    assert [t["id"] for t in listed.json()] == [task["id"]]

    got = await client.get(f"/api/v1/tasks/{task['id']}", headers=auth_headers)
    assert got.json()["id"] == task["id"]

    patched = await client.patch(
        f"/api/v1/tasks/{task['id']}", json={"status": "done"}, headers=auth_headers
    )
    assert patched.status_code == 200
    assert patched.json()["status"] == "done"
    assert patched.json()["title"] == "Write tests"

    deleted = await client.delete(f"/api/v1/tasks/{task['id']}", headers=auth_headers)
    assert deleted.status_code == 204
    gone = await client.get(f"/api/v1/tasks/{task['id']}", headers=auth_headers)
    assert gone.status_code == 404


async def test_task_validation(client, auth_headers):
    bad_priority = await client.post(
        "/api/v1/tasks", json={**TASK, "priority": 9}, headers=auth_headers
    )
    missing_title = await client.post(
        "/api/v1/tasks", json={"due_at": "2030-01-15T12:00:00Z"}, headers=auth_headers
    )
    assert bad_priority.status_code == 422
    assert missing_title.status_code == 422


async def test_task_of_another_user_is_hidden(client, auth_headers, other_auth_headers):
    task = (await client.post("/api/v1/tasks", json=TASK, headers=auth_headers)).json()
    url = f"/api/v1/tasks/{task['id']}"

    assert (await client.get(url, headers=other_auth_headers)).status_code == 404
    patch = await client.patch(url, json={"title": "x"}, headers=other_auth_headers)
    assert patch.status_code == 404
    assert (await client.delete(url, headers=other_auth_headers)).status_code == 404
    assert (await client.get("/api/v1/tasks", headers=other_auth_headers)).json() == []


async def test_get_missing_or_foreign_task_is_404_task_not_found(
    client, auth_headers, other_auth_headers
):
    task = (await client.post("/api/v1/tasks", json=TASK, headers=auth_headers)).json()

    foreign = await client.get(f"/api/v1/tasks/{task['id']}", headers=other_auth_headers)
    missing = await client.get("/api/v1/tasks/999999", headers=auth_headers)

    for r in (foreign, missing):
        assert r.status_code == 404
        assert r.json()["error"] == {
            "code": "not_found",
            "message": "Task not found",
            "details": None,
        }
