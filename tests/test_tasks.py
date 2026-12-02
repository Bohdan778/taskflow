TASK = {"title": "Write tests", "due_date": "2030-01-15", "priority": 2}


async def test_task_crud_flow(client, auth_headers):
    created = await client.post("/tasks", json=TASK, headers=auth_headers)
    assert created.status_code == 200
    task = created.json()
    assert task["title"] == "Write tests"
    assert task["completed"] is False

    listed = await client.get("/tasks", headers=auth_headers)
    assert [t["id"] for t in listed.json()] == [task["id"]]

    got = await client.get(f"/tasks/{task['id']}", headers=auth_headers)
    assert got.json()["id"] == task["id"]

    patched = await client.patch(
        f"/tasks/{task['id']}", json={"completed": True}, headers=auth_headers
    )
    assert patched.status_code == 200
    assert patched.json()["completed"] is True
    assert patched.json()["title"] == "Write tests"

    deleted = await client.delete(f"/tasks/{task['id']}", headers=auth_headers)
    assert deleted.status_code == 204
    gone = await client.get(f"/tasks/{task['id']}", headers=auth_headers)
    assert gone.status_code == 404


async def test_task_validation(client, auth_headers):
    bad_priority = await client.post(
        "/tasks", json={**TASK, "priority": 9}, headers=auth_headers
    )
    missing_title = await client.post(
        "/tasks", json={"due_date": "2030-01-15"}, headers=auth_headers
    )
    assert bad_priority.status_code == 422
    assert missing_title.status_code == 422


async def test_task_of_another_user_is_hidden(client, auth_headers, other_auth_headers):
    task = (await client.post("/tasks", json=TASK, headers=auth_headers)).json()
    url = f"/tasks/{task['id']}"

    assert (await client.get(url, headers=other_auth_headers)).status_code == 404
    patch = await client.patch(url, json={"title": "x"}, headers=other_auth_headers)
    assert patch.status_code == 404
    assert (await client.delete(url, headers=other_auth_headers)).status_code == 404
    assert (await client.get("/tasks", headers=other_auth_headers)).json() == []
