"""Extended task fields (issue #6): start_at, due_at, estimated_duration,
position, updated_at, completed_at. All datetimes are timezone-aware UTC."""

from datetime import UTC, datetime, timedelta
from decimal import Decimal

URL = "/api/v1/tasks"
BASE = {"title": "Write tests", "priority": 2}


def _dt(value: str) -> datetime:
    return datetime.fromisoformat(value.replace("Z", "+00:00"))


async def _create(client, headers, **extra) -> dict:
    r = await client.post(URL, json={**BASE, **extra}, headers=headers)
    assert r.status_code == 200, r.text
    return r.json()


async def test_dates_are_optional(client, auth_headers):
    task = await _create(client, auth_headers)
    assert task["start_at"] is None
    assert task["due_at"] is None
    assert task["estimated_duration"] is None
    assert task["completed_at"] is None
    assert "due_date" not in task


async def test_due_at_with_offset_is_stored_and_returned_in_utc(client, auth_headers):
    task = await _create(
        client,
        auth_headers,
        start_at="2030-01-15T09:00:00+02:00",
        due_at="2030-01-15T18:30:00+02:00",
        estimated_duration=90,
    )
    assert _dt(task["start_at"]) == datetime(2030, 1, 15, 7, 0, tzinfo=UTC)
    assert _dt(task["due_at"]) == datetime(2030, 1, 15, 16, 30, tzinfo=UTC)
    assert _dt(task["due_at"]).utcoffset() == timedelta(0)
    assert task["estimated_duration"] == 90


async def test_naive_datetime_is_rejected(client, auth_headers):
    r = await client.post(
        URL, json={**BASE, "due_at": "2030-01-15T18:30:00"}, headers=auth_headers
    )
    assert r.status_code == 422


async def test_invalid_values_are_rejected(client, auth_headers):
    for bad in (
        {"estimated_duration": 0},
        {"estimated_duration": -5},
        {"start_at": "2030-01-16T00:00:00Z", "due_at": "2030-01-15T00:00:00Z"},
    ):
        r = await client.post(URL, json={**BASE, **bad}, headers=auth_headers)
        assert r.status_code == 422, bad


async def test_start_after_due_is_rejected_on_update(client, auth_headers):
    task = await _create(
        client, auth_headers, start_at="2030-01-10T00:00:00Z", due_at="2030-01-20T00:00:00Z"
    )
    r = await client.patch(
        f"{URL}/{task['id']}", json={"start_at": "2030-02-01T00:00:00Z"}, headers=auth_headers
    )
    assert r.status_code == 422


async def test_position_defaults_to_end_of_users_list(client, auth_headers, other_auth_headers):
    a = await _create(client, auth_headers)
    b = await _create(client, auth_headers)
    other = await _create(client, other_auth_headers)
    assert Decimal(str(b["position"])) > Decimal(str(a["position"]))
    assert Decimal(str(other["position"])) == Decimal(str(a["position"]))


async def test_position_can_be_set_and_updated_with_fractions(client, auth_headers):
    a = await _create(client, auth_headers)
    b = await _create(client, auth_headers, position="1.5")
    assert Decimal(str(b["position"])) == Decimal("1.5")
    r = await client.patch(
        f"{URL}/{a['id']}", json={"position": "1.25"}, headers=auth_headers
    )
    assert Decimal(str(r.json()["position"])) == Decimal("1.25")


async def test_completed_at_set_on_done_and_cleared_on_return(client, auth_headers):
    task = await _create(client, auth_headers)
    url = f"{URL}/{task['id']}"

    async def move(status: str) -> dict:
        r = await client.patch(url, json={"status": status}, headers=auth_headers)
        return r.json()

    slack = timedelta(seconds=5)
    before = datetime.now(UTC)
    completed_at = _dt((await move("done"))["completed_at"])
    assert before - slack <= completed_at <= datetime.now(UTC) + slack

    # done -> done does not move the timestamp
    assert _dt((await move("done"))["completed_at"]) == completed_at

    # done -> archived keeps it (task is still finished)
    assert (await move("archived"))["completed_at"] is not None

    assert (await move("in_progress"))["completed_at"] is None


async def test_updated_at_moves_on_change_but_not_created_at(client, auth_headers):
    task = await _create(client, auth_headers)
    assert _dt(task["updated_at"]) >= _dt(task["created_at"])
    assert _dt(task["created_at"]).tzinfo is not None
    assert _dt(task["updated_at"]).tzinfo is not None

    r = await client.patch(
        f"{URL}/{task['id']}", json={"title": "Renamed"}, headers=auth_headers
    )
    updated = r.json()
    assert _dt(updated["updated_at"]) > _dt(task["updated_at"])
    assert updated["created_at"] == task["created_at"]


async def test_updated_at_moves_on_status_only_change(client, auth_headers):
    task = await _create(client, auth_headers)
    r = await client.patch(
        f"{URL}/{task['id']}", json={"status": "in_progress"}, headers=auth_headers
    )
    assert _dt(r.json()["updated_at"]) > _dt(task["updated_at"])


async def test_null_for_required_fields_is_rejected_on_update(client, auth_headers):
    task = await _create(client, auth_headers)
    for field in ("title", "priority", "status", "position"):
        r = await client.patch(
            f"{URL}/{task['id']}", json={field: None}, headers=auth_headers
        )
        assert r.status_code == 422, field
