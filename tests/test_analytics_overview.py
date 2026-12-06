from datetime import UTC, datetime, timedelta


async def test_overview_is_empty_for_new_user(client, auth_headers):
    r = await client.get("/api/v1/analytics/overview", headers=auth_headers)
    assert r.status_code == 200
    assert r.json() == {
        "tasks_total": 0,
        "tasks_completed": 0,
        "tasks_pending": 0,
        "habits_total": 0,
        "best_current_streak": 0,
        "upcoming_events": 0,
    }


async def test_overview_counts_only_own_data(client, auth_headers, other_auth_headers):
    payload = {"due_at": "2030-01-15T12:00:00Z"}
    task = (
        await client.post("/api/v1/tasks", json={"title": "A", **payload}, headers=auth_headers)
    ).json()
    await client.post("/api/v1/tasks", json={"title": "B", **payload}, headers=auth_headers)
    await client.patch(f"/api/v1/tasks/{task['id']}", json={"status": "done"}, headers=auth_headers)
    await client.post("/api/v1/habits", json={"name": "Read"}, headers=auth_headers)
    await client.post(
        "/api/v1/tasks", json={"title": "Other", **payload}, headers=other_auth_headers
    )

    body = (await client.get("/api/v1/analytics/overview", headers=auth_headers)).json()
    assert body["tasks_total"] == 2
    assert body["tasks_completed"] == 1
    assert body["tasks_pending"] == 1
    assert body["habits_total"] == 1


async def test_upcoming_events_are_the_next_seven_days_in_utc(client, auth_headers):
    """start_time is an instant: "now" must be one too, whatever the server's
    local time zone is."""
    now = datetime.now(UTC)
    for title, start in (
        ("started 30 minutes ago", now - timedelta(minutes=30)),
        ("in 30 minutes", now + timedelta(minutes=30)),
        ("in 6 days", now + timedelta(days=6)),
        ("in 8 days", now + timedelta(days=8)),
    ):
        r = await client.post(
            "/api/v1/schedule",
            json={
                "title": title,
                "start_time": start.isoformat(),
                "end_time": (start + timedelta(minutes=20)).isoformat(),
            },
            headers=auth_headers,
        )
        assert r.status_code == 201, r.text

    body = (await client.get("/api/v1/analytics/overview", headers=auth_headers)).json()
    assert body["upcoming_events"] == 2
