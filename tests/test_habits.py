from datetime import date, timedelta


async def _create_habit(client, headers, name="Read"):
    r = await client.post("/api/v1/habits", json={"name": name}, headers=headers)
    assert r.status_code == 201
    return r.json()


async def test_habit_log_and_stats(client, auth_headers):
    habit = await _create_habit(client, auth_headers)
    today = date.today()

    for day in (today - timedelta(days=1), today):
        r = await client.post(
            f"/api/v1/habits/{habit['id']}/logs",
            params={"log_date": day.isoformat()},
            headers=auth_headers,
        )
        assert r.status_code == 201

    stats = await client.get(f"/api/v1/habits/{habit['id']}/stats", headers=auth_headers)
    assert stats.status_code == 200
    assert stats.json() == {
        "habit_id": habit["id"],
        "total_logs": 2,
        "current_streak": 2,
        "longest_streak": 2,
        "done_today": True,
    }

    listed = await client.get("/api/v1/habits", headers=auth_headers)
    assert len(listed.json()[0]["logs"]) == 2


async def test_habit_log_rejects_duplicate_and_future_date(client, auth_headers):
    habit = await _create_habit(client, auth_headers)
    url = f"/api/v1/habits/{habit['id']}/logs"

    assert (await client.post(url, headers=auth_headers)).status_code == 201
    assert (await client.post(url, headers=auth_headers)).status_code == 409

    future = (date.today() + timedelta(days=1)).isoformat()
    r = await client.post(url, params={"log_date": future}, headers=auth_headers)
    assert r.status_code == 400


async def test_habit_delete_and_isolation(client, auth_headers, other_auth_headers):
    habit = await _create_habit(client, auth_headers)
    url = f"/api/v1/habits/{habit['id']}"

    assert (await client.get(f"{url}/stats", headers=other_auth_headers)).status_code == 404
    assert (await client.delete(url, headers=other_auth_headers)).status_code == 404

    assert (await client.delete(url, headers=auth_headers)).status_code == 204
    assert (await client.get("/api/v1/habits", headers=auth_headers)).json() == []
