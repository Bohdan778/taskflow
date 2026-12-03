def _event(start: str, end: str, title: str = "Meeting") -> dict:
    return {"title": title, "start_time": start, "end_time": end}


async def test_event_crud_flow(client, auth_headers):
    created = await client.post(
        "/api/v1/schedule",
        json=_event("2030-01-15T10:00:00", "2030-01-15T11:00:00"),
        headers=auth_headers,
    )
    assert created.status_code == 201
    event = created.json()
    url = f"/api/v1/schedule/{event['id']}"

    assert (await client.get(url, headers=auth_headers)).status_code == 200
    listed = await client.get("/api/v1/schedule", headers=auth_headers)
    assert [e["id"] for e in listed.json()] == [event["id"]]

    patched = await client.patch(url, json={"title": "Renamed"}, headers=auth_headers)
    assert patched.status_code == 200
    assert patched.json()["title"] == "Renamed"

    assert (await client.delete(url, headers=auth_headers)).status_code == 204
    assert (await client.get(url, headers=auth_headers)).status_code == 404


async def test_event_end_must_be_after_start(client, auth_headers):
    r = await client.post(
        "/api/v1/schedule",
        json=_event("2030-01-15T11:00:00", "2030-01-15T10:00:00"),
        headers=auth_headers,
    )
    assert r.status_code == 422


async def test_overlapping_events_conflict_but_adjacent_ones_do_not(
    client, auth_headers
):
    await client.post(
        "/api/v1/schedule",
        json=_event("2030-01-15T10:00:00", "2030-01-15T11:00:00"),
        headers=auth_headers,
    )

    overlap = await client.post(
        "/api/v1/schedule",
        json=_event("2030-01-15T10:30:00", "2030-01-15T11:30:00"),
        headers=auth_headers,
    )
    adjacent = await client.post(
        "/api/v1/schedule",
        json=_event("2030-01-15T11:00:00", "2030-01-15T12:00:00"),
        headers=auth_headers,
    )
    assert overlap.status_code == 409
    assert adjacent.status_code == 201


async def test_patch_into_overlap_conflicts(client, auth_headers):
    await client.post(
        "/api/v1/schedule",
        json=_event("2030-01-15T10:00:00", "2030-01-15T11:00:00"),
        headers=auth_headers,
    )
    second = (
        await client.post(
            "/api/v1/schedule",
            json=_event("2030-01-15T12:00:00", "2030-01-15T13:00:00"),
            headers=auth_headers,
        )
    ).json()

    r = await client.patch(
        f"/api/v1/schedule/{second['id']}",
        json={"start_time": "2030-01-15T10:30:00"},
        headers=auth_headers,
    )
    assert r.status_code == 409


async def test_event_of_another_user_is_hidden_and_does_not_conflict(
    client, auth_headers, other_auth_headers
):
    slot = _event("2030-01-15T10:00:00", "2030-01-15T11:00:00")
    event = (await client.post("/api/v1/schedule", json=slot, headers=auth_headers)).json()

    hidden = await client.get(f"/api/v1/schedule/{event['id']}", headers=other_auth_headers)
    assert hidden.status_code == 404
    same_slot = await client.post("/api/v1/schedule", json=slot, headers=other_auth_headers)
    assert same_slot.status_code == 201
