from datetime import UTC, datetime

import pytest
from sqlalchemy import text

from app.modules.schedule.schemas import EVENTS_PAGE_MAX

URL = "/api/v1/schedule"
TASKS = "/api/v1/tasks"


def _event(start: str, end: str, title: str = "Meeting", **extra) -> dict:
    return {"title": title, "start_time": start, "end_time": end, **extra}


def _utc(value: str) -> datetime:
    return datetime.fromisoformat(value.replace("Z", "+00:00"))


async def _create(
    client, headers, start="2030-01-15T10:00:00Z", end="2030-01-15T11:00:00Z", **extra
) -> dict:
    r = await client.post(URL, json=_event(start, end, **extra), headers=headers)
    assert r.status_code == 201, r.text
    return r.json()


async def _task(client, headers) -> dict:
    r = await client.post(TASKS, json={"title": "t"}, headers=headers)
    assert r.status_code == 200, r.text
    return r.json()


async def test_event_crud_flow(client, auth_headers):
    event = await _create(client, auth_headers)
    url = f"{URL}/{event['id']}"

    assert (await client.get(url, headers=auth_headers)).status_code == 200
    listed = await client.get(URL, headers=auth_headers)
    assert [e["id"] for e in listed.json()] == [event["id"]]

    patched = await client.patch(url, json={"title": "Renamed"}, headers=auth_headers)
    assert patched.status_code == 200
    assert patched.json()["title"] == "Renamed"

    assert (await client.delete(url, headers=auth_headers)).status_code == 204
    assert (await client.get(url, headers=auth_headers)).status_code == 404


async def test_event_end_must_be_after_start(client, auth_headers):
    for end in ("2030-01-15T10:00:00Z", "2030-01-15T09:00:00Z"):
        r = await client.post(URL, json=_event("2030-01-15T10:00:00Z", end), headers=auth_headers)
        assert r.status_code == 422, end


async def test_patch_end_before_the_stored_start_is_422(client, auth_headers):
    """Only end_time is sent: the check uses the stored start_time."""
    event = await _create(client, auth_headers)
    r = await client.patch(
        f"{URL}/{event['id']}", json={"end_time": "2030-01-15T09:00:00Z"}, headers=auth_headers
    )
    assert r.status_code == 422, r.text
    got = (await client.get(f"{URL}/{event['id']}", headers=auth_headers)).json()
    assert _utc(got["end_time"]) == datetime(2030, 1, 15, 11, tzinfo=UTC)


async def test_overlapping_events_conflict_but_adjacent_ones_do_not(client, auth_headers):
    await _create(client, auth_headers)

    overlap = await client.post(
        URL, json=_event("2030-01-15T10:30:00Z", "2030-01-15T11:30:00Z"), headers=auth_headers
    )
    adjacent = await client.post(
        URL, json=_event("2030-01-15T11:00:00Z", "2030-01-15T12:00:00Z"), headers=auth_headers
    )
    assert overlap.status_code == 409
    assert adjacent.status_code == 201


async def test_overlap_is_checked_across_time_zones(client, auth_headers):
    """11:30+02:00 is 09:30 UTC, inside 09:00-10:00 UTC."""
    await _create(client, auth_headers, start="2030-01-15T09:00:00Z", end="2030-01-15T10:00:00Z")
    r = await client.post(
        URL,
        json=_event("2030-01-15T11:30:00+02:00", "2030-01-15T12:30:00+02:00"),
        headers=auth_headers,
    )
    assert r.status_code == 409, r.text


async def test_patch_into_overlap_conflicts(client, auth_headers):
    await _create(client, auth_headers)
    second = await _create(
        client, auth_headers, start="2030-01-15T12:00:00Z", end="2030-01-15T13:00:00Z"
    )

    r = await client.patch(
        f"{URL}/{second['id']}", json={"start_time": "2030-01-15T10:30:00Z"}, headers=auth_headers
    )
    assert r.status_code == 409


# --- #23: what a conflict tells the client ----------------------------------------


async def test_conflict_names_the_events_in_the_way(client, auth_headers):
    """The 409 lists the user's events the new time collides with, as GET
    returns them, ordered by start_time."""
    later = await _create(
        client, auth_headers, start="2030-01-15T12:00:00Z", end="2030-01-15T13:00:00Z"
    )
    earlier = await _create(client, auth_headers)  # 10:00-11:00
    await _create(client, auth_headers, start="2030-01-15T14:00:00Z", end="2030-01-15T15:00:00Z")

    r = await client.post(
        URL, json=_event("2030-01-15T10:30:00Z", "2030-01-15T12:30:00Z"), headers=auth_headers
    )

    assert r.status_code == 409, r.text
    error = r.json()["error"]
    assert error["code"] == "conflict"
    assert error["message"] == "This time overlaps with another event"
    assert error["details"] == [earlier, later]


async def test_patch_conflict_names_the_events_in_the_way_but_not_itself(client, auth_headers):
    first = await _create(client, auth_headers)  # 10:00-11:00
    second = await _create(
        client, auth_headers, start="2030-01-15T12:00:00Z", end="2030-01-15T13:00:00Z"
    )

    r = await client.patch(
        f"{URL}/{second['id']}", json={"start_time": "2030-01-15T10:30:00Z"}, headers=auth_headers
    )

    assert r.status_code == 409, r.text
    assert r.json()["error"]["details"] == [first]


async def test_conflict_details_are_capped_at_ten_earliest_events(client, auth_headers):
    created = [
        await _create(
            client, auth_headers, start=f"2030-01-15T{h:02}:00:00Z", end=f"2030-01-15T{h:02}:30:00Z"
        )
        for h in range(12)
    ]

    r = await client.post(
        URL, json=_event("2030-01-15T00:00:00Z", "2030-01-15T23:00:00Z"), headers=auth_headers
    )

    assert r.status_code == 409, r.text
    assert [e["id"] for e in r.json()["error"]["details"]] == [e["id"] for e in created[:10]]


@pytest.mark.parametrize(
    "change",
    [
        {"title": "Renamed"},
        {"start_time": "2030-01-15T10:15:00Z"},  # shrink inside its own slot
        {"start_time": "2030-01-15T09:00:00Z", "end_time": "2030-01-15T11:00:00Z"},  # grow
    ],
)
async def test_an_event_does_not_conflict_with_itself(client, auth_headers, change):
    event = await _create(client, auth_headers)  # 10:00-11:00
    r = await client.patch(f"{URL}/{event['id']}", json=change, headers=auth_headers)
    assert r.status_code == 200, r.text


async def test_event_of_another_user_is_hidden_and_does_not_conflict(
    client, auth_headers, other_auth_headers
):
    slot = _event("2030-01-15T10:00:00Z", "2030-01-15T11:00:00Z")
    event = (await client.post(URL, json=slot, headers=auth_headers)).json()

    hidden = await client.get(f"{URL}/{event['id']}", headers=other_auth_headers)
    assert hidden.status_code == 404
    same_slot = await client.post(URL, json=slot, headers=other_auth_headers)
    assert same_slot.status_code == 201


# --- #22: timezone-aware times -------------------------------------------------


@pytest.mark.parametrize("field", ["start_time", "end_time"])
async def test_naive_time_is_rejected_on_create(client, auth_headers, field):
    body = _event("2030-01-15T10:00:00Z", "2030-01-15T11:00:00Z")
    body[field] = body[field].removesuffix("Z")
    r = await client.post(URL, json=body, headers=auth_headers)
    assert r.status_code == 422, r.text


@pytest.mark.parametrize("field", ["start_time", "end_time"])
async def test_naive_time_is_rejected_on_patch(client, auth_headers, field):
    event = await _create(client, auth_headers)
    value = "2030-01-15T10:30:00" if field == "end_time" else "2030-01-15T10:15:00"
    r = await client.patch(f"{URL}/{event['id']}", json={field: value}, headers=auth_headers)
    assert r.status_code == 422, r.text


async def test_times_are_stored_and_returned_in_utc(client, auth_headers):
    event = await _create(
        client, auth_headers, start="2030-01-15T12:00:00+02:00", end="2030-01-15T13:30:00+02:00"
    )
    got = (await client.get(f"{URL}/{event['id']}", headers=auth_headers)).json()
    for body in (event, got):
        start, end = _utc(body["start_time"]), _utc(body["end_time"])
        assert start == datetime(2030, 1, 15, 10, tzinfo=UTC)
        assert end == datetime(2030, 1, 15, 11, 30, tzinfo=UTC)
        assert start.utcoffset() == end.utcoffset() == UTC.utcoffset(None)


async def test_list_is_ordered_by_the_real_instant(client, auth_headers):
    """09:00+05:00 (04:00 UTC) comes before 06:00Z although its local hour is later."""
    late = await _create(
        client, auth_headers, start="2030-01-15T06:00:00Z", end="2030-01-15T07:00:00Z"
    )
    early = await _create(
        client, auth_headers, start="2030-01-15T09:00:00+05:00", end="2030-01-15T10:00:00+05:00"
    )
    listed = (await client.get(URL, headers=auth_headers)).json()
    assert [e["id"] for e in listed] == [early["id"], late["id"]]


# --- #25: listing a range (the calendar loads only what is on screen) -------------


async def _listed(client, headers, **params) -> list[int]:
    r = await client.get(URL, params=params, headers=headers)
    assert r.status_code == 200, r.text
    return [e["id"] for e in r.json()]


async def test_list_filters_by_range(client, auth_headers):
    await _create(client, auth_headers, start="2030-01-15T08:00:00Z", end="2030-01-15T09:00:00Z")
    middle = await _create(
        client, auth_headers, start="2030-01-15T10:00:00Z", end="2030-01-15T11:00:00Z"
    )
    await _create(client, auth_headers, start="2030-01-15T12:00:00Z", end="2030-01-15T13:00:00Z")

    ids = await _listed(
        client, auth_headers, start="2030-01-15T10:30:00Z", end="2030-01-15T12:00:00Z"
    )
    assert ids == [middle["id"]]


async def test_list_range_includes_an_event_that_started_before_it(client, auth_headers):
    await _create(client, auth_headers, start="2030-01-15T20:00:00Z", end="2030-01-15T21:00:00Z")
    await _create(client, auth_headers, start="2030-01-16T02:00:00Z", end="2030-01-16T03:00:00Z")
    night = await _create(
        client, auth_headers, start="2030-01-15T23:00:00Z", end="2030-01-16T01:00:00Z"
    )
    # The range starts inside the event, or ends inside it.
    assert await _listed(
        client, auth_headers, start="2030-01-16T00:00:00Z", end="2030-01-16T01:30:00Z"
    ) == [night["id"]]
    assert await _listed(
        client, auth_headers, start="2030-01-15T22:00:00Z", end="2030-01-15T23:30:00Z"
    ) == [night["id"]]


async def test_list_range_excludes_events_touching_its_edges(client, auth_headers):
    await _create(client, auth_headers, start="2030-01-15T09:00:00Z", end="2030-01-15T10:00:00Z")
    assert await _listed(client, auth_headers, start="2030-01-15T10:00:00Z") == []
    assert await _listed(client, auth_headers, end="2030-01-15T09:00:00Z") == []


async def test_list_without_limit_is_one_page(client, auth_headers, user, db_engine):
    """No limit is a page of EVENTS_PAGE_MAX (#329); X-Total-Count counts
    every event of the range and offset reaches the rest."""
    async with db_engine.begin() as conn:
        await conn.execute(
            text(
                "INSERT INTO schedule_events (user_id, title, start_time, end_time) "
                "SELECT :user, 'e' || n, CAST(:base AS timestamptz) + n * interval '1 hour', "
                "CAST(:base AS timestamptz) + n * interval '1 hour' + interval '30 minutes' "
                "FROM generate_series(1, :count) AS n"
            ),
            {
                "user": user["id"],
                "base": _utc("2030-01-01T00:00:00Z"),
                "count": EVENTS_PAGE_MAX + 1,
            },
        )

    r = await client.get(URL, headers=auth_headers)
    assert r.status_code == 200, r.text
    assert [e["title"] for e in r.json()] == [f"e{n}" for n in range(1, EVENTS_PAGE_MAX + 1)]
    assert r.headers["X-Total-Count"] == str(EVENTS_PAGE_MAX + 1)
    r = await client.get(URL, params={"offset": EVENTS_PAGE_MAX}, headers=auth_headers)
    assert [e["title"] for e in r.json()] == [f"e{EVENTS_PAGE_MAX + 1}"]
    assert r.headers["X-Total-Count"] == str(EVENTS_PAGE_MAX + 1)


async def test_list_limit_offset_and_total_follow_the_range(client, auth_headers):
    a = await _create(
        client, auth_headers, start="2030-01-15T08:00:00Z", end="2030-01-15T09:00:00Z"
    )
    b = await _create(
        client, auth_headers, start="2030-01-15T10:00:00Z", end="2030-01-15T11:00:00Z"
    )
    c = await _create(
        client, auth_headers, start="2030-01-15T12:00:00Z", end="2030-01-15T13:00:00Z"
    )
    await _create(client, auth_headers, start="2030-01-17T12:00:00Z", end="2030-01-17T13:00:00Z")
    day = {"start": "2030-01-15T00:00:00Z", "end": "2030-01-16T00:00:00Z"}

    r = await client.get(URL, params={**day, "limit": 2}, headers=auth_headers)
    assert [e["id"] for e in r.json()] == [a["id"], b["id"]]
    assert r.headers["X-Total-Count"] == "3"
    r = await client.get(URL, params={**day, "limit": 2, "offset": 2}, headers=auth_headers)
    assert [e["id"] for e in r.json()] == [c["id"]]
    assert r.headers["X-Total-Count"] == "3"
    r = await client.get(URL, params=day, headers=auth_headers)
    assert r.headers["X-Total-Count"] == "3"
    r = await client.get(URL, params={**day, "offset": 10}, headers=auth_headers)
    assert r.json() == []
    assert r.headers["X-Total-Count"] == "3"


@pytest.mark.parametrize(
    "params",
    [
        {"limit": 0},
        {"limit": EVENTS_PAGE_MAX + 1},
        {"offset": -1},
        {"offset": 2**31},
        {"start": "2030-01-15T10:00:00Z", "end": "2030-01-15T10:00:00Z"},
        {"start": "2030-01-15T11:00:00Z", "end": "2030-01-15T10:00:00Z"},
        {"start": "2030-01-15T10:00:00"},  # naive
        {"end": "not-a-date"},
    ],
)
async def test_list_range_is_validated(client, auth_headers, params):
    r = await client.get(URL, params=params, headers=auth_headers)
    assert r.status_code == 422, r.text


# --- #22: validation and PATCH semantics ----------------------------------------


@pytest.mark.parametrize("title", ["", "   ", "x" * 201])
async def test_bad_title_is_422(client, auth_headers, title):
    r = await client.post(
        URL,
        json=_event("2030-01-15T10:00:00Z", "2030-01-15T11:00:00Z", title),
        headers=auth_headers,
    )
    assert r.status_code == 422, r.text


async def test_title_is_stripped(client, auth_headers):
    event = await _create(client, auth_headers, title="  Standup  ")
    assert event["title"] == "Standup"


@pytest.mark.parametrize("field", ["title", "start_time", "end_time"])
async def test_patch_null_for_a_required_field_is_422(client, auth_headers, field):
    event = await _create(client, auth_headers)
    r = await client.patch(f"{URL}/{event['id']}", json={field: None}, headers=auth_headers)
    assert r.status_code == 422, r.text


async def test_patch_null_description_clears_it_and_omitted_fields_stay(client, auth_headers):
    event = await _create(client, auth_headers, description="agenda")
    r = await client.patch(f"{URL}/{event['id']}", json={"description": None}, headers=auth_headers)
    assert r.status_code == 200, r.text
    assert r.json()["description"] is None
    assert r.json()["title"] == event["title"]
    assert r.json()["start_time"] == event["start_time"]


# --- #22: link to a task ----------------------------------------------------------


async def test_event_has_no_task_by_default(client, auth_headers):
    event = await _create(client, auth_headers)
    assert event["task_id"] is None


async def test_event_can_be_linked_to_own_task(client, auth_headers):
    task = await _task(client, auth_headers)
    event = await _create(client, auth_headers, task_id=task["id"])
    assert event["task_id"] == task["id"]
    got = (await client.get(f"{URL}/{event['id']}", headers=auth_headers)).json()
    assert got["task_id"] == task["id"]


async def test_event_cannot_be_linked_to_a_task_of_another_user(
    client, auth_headers, other_auth_headers
):
    foreign = await _task(client, other_auth_headers)
    r = await client.post(
        URL,
        json=_event("2030-01-15T10:00:00Z", "2030-01-15T11:00:00Z", task_id=foreign["id"]),
        headers=auth_headers,
    )
    assert r.status_code == 404, r.text
    assert r.json()["error"]["message"] == "Task not found"
    assert (await client.get(URL, headers=auth_headers)).json() == []


async def test_event_cannot_be_linked_to_a_missing_task(client, auth_headers):
    r = await client.post(
        URL,
        json=_event("2030-01-15T10:00:00Z", "2030-01-15T11:00:00Z", task_id=999999),
        headers=auth_headers,
    )
    assert r.status_code == 404, r.text
    assert r.json()["error"]["message"] == "Task not found"


@pytest.mark.parametrize("task_id", [0, 2**31])
async def test_out_of_range_task_id_is_422(client, auth_headers, task_id):
    r = await client.post(
        URL,
        json=_event("2030-01-15T10:00:00Z", "2030-01-15T11:00:00Z", task_id=task_id),
        headers=auth_headers,
    )
    assert r.status_code == 422, r.text


async def test_patch_links_relinks_and_unlinks_a_task(client, auth_headers):
    first, second = await _task(client, auth_headers), await _task(client, auth_headers)
    event = await _create(client, auth_headers)
    url = f"{URL}/{event['id']}"

    for task_id in (first["id"], second["id"], None):
        r = await client.patch(url, json={"task_id": task_id}, headers=auth_headers)
        assert r.status_code == 200, r.text
        assert r.json()["task_id"] == task_id


async def test_patch_to_a_task_of_another_user_is_404_and_keeps_the_link(
    client, auth_headers, other_auth_headers
):
    own = await _task(client, auth_headers)
    foreign = await _task(client, other_auth_headers)
    event = await _create(client, auth_headers, task_id=own["id"])

    r = await client.patch(
        f"{URL}/{event['id']}", json={"task_id": foreign["id"]}, headers=auth_headers
    )
    assert r.status_code == 404, r.text
    assert r.json()["error"]["message"] == "Task not found"
    got = (await client.get(f"{URL}/{event['id']}", headers=auth_headers)).json()
    assert got["task_id"] == own["id"]


async def test_event_stays_when_its_task_is_deleted(client, auth_headers):
    task = await _task(client, auth_headers)
    event = await _create(client, auth_headers, task_id=task["id"])

    assert (await client.delete(f"{TASKS}/{task['id']}", headers=auth_headers)).status_code == 204

    got = await client.get(f"{URL}/{event['id']}", headers=auth_headers)
    assert got.status_code == 200, got.text
    assert got.json()["task_id"] is None


@pytest.mark.parametrize("how", ["create", "patch"])
async def test_missing_task_is_reported_before_an_overlap(client, auth_headers, how):
    """A request wrong in both ways gets the 404 for the task first: fixing
    only the time would not make it succeed."""
    taken = await _create(client, auth_headers)
    body = {"task_id": 999999, "start_time": taken["start_time"], "end_time": taken["end_time"]}
    if how == "create":
        r = await client.post(URL, json={"title": "e", **body}, headers=auth_headers)
    else:
        other = await _create(
            client, auth_headers, start="2030-01-15T12:00:00Z", end="2030-01-15T13:00:00Z"
        )
        r = await client.patch(f"{URL}/{other['id']}", json=body, headers=auth_headers)
    assert r.status_code == 404, r.text
    assert r.json()["error"]["message"] == "Task not found"
