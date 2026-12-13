"""A habit's schedule and look: frequency, time of day, colour, icon, order,
and editing them with PATCH /habits/{id} (#263)."""

import pytest

DEFAULTS = {
    "color": None,
    "icon": None,
    "frequency_type": "daily",
    "frequency_value": None,
    "time_of_day": "anytime",
    "archived_at": None,
}


async def _create(client, headers, **body):
    body.setdefault("name", "Read")
    return await client.post("/api/v1/habits", json=body, headers=headers)


async def _patch(client, headers, habit_id, **body):
    return await client.patch(f"/api/v1/habits/{habit_id}", json=body, headers=headers)


async def _listed(client, headers):
    return (await client.get("/api/v1/habits", headers=headers)).json()


def _fields(habit: dict) -> dict:
    return {key: habit[key] for key in DEFAULTS}


async def test_a_new_habit_without_a_schedule_is_daily_and_anytime(client, auth_headers):
    r = await _create(client, auth_headers)

    assert r.status_code == 201, r.text
    assert _fields(r.json()) == DEFAULTS
    assert _fields((await _listed(client, auth_headers))[0]) == DEFAULTS


async def test_a_habit_is_created_with_its_schedule_and_look(client, auth_headers):
    r = await _create(
        client,
        auth_headers,
        color="teal",
        icon="dumbbell",
        frequency_type="weekly_count",
        frequency_value=3,
        time_of_day="morning",
    )

    assert r.status_code == 201, r.text
    expected = {
        **DEFAULTS,
        "color": "teal",
        "icon": "dumbbell",
        "frequency_type": "weekly_count",
        "frequency_value": 3,
        "time_of_day": "morning",
    }
    assert _fields(r.json()) == expected
    assert _fields((await _listed(client, auth_headers))[0]) == expected


@pytest.mark.parametrize(
    "frequency",
    [
        {"frequency_type": "daily", "frequency_value": 2},
        {"frequency_type": "weekly_count"},
        {"frequency_type": "weekly_count", "frequency_value": 0},
        {"frequency_type": "weekly_count", "frequency_value": 7},
        {"frequency_type": "weekdays"},
        {"frequency_type": "weekdays", "frequency_value": 0},
        {"frequency_type": "weekdays", "frequency_value": 128},
        {"frequency_value": 3},
        {"frequency_type": "hourly"},
    ],
)
async def test_a_frequency_that_does_not_add_up_is_422(client, auth_headers, frequency):
    r = await _create(client, auth_headers, **frequency)

    assert r.status_code == 422, r.text
    assert await _listed(client, auth_headers) == []


@pytest.mark.parametrize(
    "field, value",
    [("color", "chartreuse"), ("icon", "rocket-ship"), ("time_of_day", "noon")],
)
async def test_a_look_outside_the_fixed_lists_is_422(client, auth_headers, field, value):
    r = await _create(client, auth_headers, **{field: value})

    assert r.status_code == 422, r.text


async def test_weekdays_mask_monday_to_friday(client, auth_headers):
    r = await _create(client, auth_headers, frequency_type="weekdays", frequency_value=0b0011111)

    assert r.status_code == 201, r.text
    assert r.json()["frequency_value"] == 31


async def test_habits_are_listed_in_their_order_new_ones_last(
    client, auth_headers, other_auth_headers
):
    for name in ("Read", "Run"):
        assert (await _create(client, auth_headers, name=name)).status_code == 201
    # Another user's habits do not move this user's to the end.
    assert (await _create(client, other_auth_headers, name="Theirs")).status_code == 201
    assert (await _create(client, auth_headers, name="Swim")).status_code == 201

    listed = await _listed(client, auth_headers)

    assert [h["name"] for h in listed] == ["Read", "Run", "Swim"]
    assert [h["sort_order"] for h in listed] == [1, 2, 3]
    assert [h["sort_order"] for h in await _listed(client, other_auth_headers)] == [1]


async def test_patch_changes_only_the_fields_sent(client, auth_headers):
    habit = (
        await _create(client, auth_headers, description="Ten pages", color="blue", icon="book-open")
    ).json()

    r = await _patch(client, auth_headers, habit["id"], name="Read a book", time_of_day="evening")

    assert r.status_code == 200, r.text
    body = r.json()
    assert body["name"] == "Read a book"
    assert body["time_of_day"] == "evening"
    assert (body["description"], body["color"], body["icon"]) == ("Ten pages", "blue", "book-open")
    assert body["frequency_type"] == "daily"
    listed = (await _listed(client, auth_headers))[0]
    assert {k: listed[k] for k in body if k in listed} == body


async def test_patch_clears_the_fields_that_may_be_empty(client, auth_headers):
    habit = (
        await _create(client, auth_headers, description="Ten pages", color="blue", icon="book-open")
    ).json()

    r = await _patch(client, auth_headers, habit["id"], description=None, color=None, icon=None)

    assert r.status_code == 200, r.text
    assert (r.json()["description"], r.json()["color"], r.json()["icon"]) == (None, None, None)


async def test_patch_changes_the_frequency_as_a_pair(client, auth_headers):
    habit = (await _create(client, auth_headers)).json()
    url_id = habit["id"]

    r = await _patch(
        client, auth_headers, url_id, frequency_type="weekdays", frequency_value=0b1000101
    )
    assert r.status_code == 200, r.text
    assert (r.json()["frequency_type"], r.json()["frequency_value"]) == ("weekdays", 69)

    r = await _patch(client, auth_headers, url_id, frequency_type="daily", frequency_value=None)
    assert r.status_code == 200, r.text
    assert (r.json()["frequency_type"], r.json()["frequency_value"]) == ("daily", None)


@pytest.mark.parametrize(
    "body",
    [
        {"frequency_type": "weekly_count"},
        {"frequency_value": 3},
        {"frequency_type": "weekly_count", "frequency_value": 9},
        {"frequency_type": "daily", "frequency_value": 1},
    ],
)
async def test_patch_with_half_a_frequency_or_a_wrong_one_is_422(client, auth_headers, body):
    habit = (
        await _create(client, auth_headers, frequency_type="weekly_count", frequency_value=3)
    ).json()

    r = await _patch(client, auth_headers, habit["id"], **body)

    assert r.status_code == 422, r.text
    listed = (await _listed(client, auth_headers))[0]
    assert (listed["frequency_type"], listed["frequency_value"]) == ("weekly_count", 3)


@pytest.mark.parametrize("field", ["name", "time_of_day", "frequency_type"])
async def test_patch_rejects_null_for_fields_that_cannot_be_empty(client, auth_headers, field):
    habit = (await _create(client, auth_headers)).json()
    body = {field: None}
    if field == "frequency_type":
        body["frequency_value"] = None

    r = await _patch(client, auth_headers, habit["id"], **body)

    assert r.status_code == 422, r.text


async def test_patch_rejects_an_empty_or_too_long_name(client, auth_headers):
    habit = (await _create(client, auth_headers)).json()

    for name in ("", "x" * 101):
        r = await _patch(client, auth_headers, habit["id"], name=name)
        assert r.status_code == 422, r.text


async def test_patch_of_another_users_or_a_missing_habit_is_404(
    client, auth_headers, other_auth_headers
):
    habit = (await _create(client, auth_headers)).json()

    r = await _patch(client, other_auth_headers, habit["id"], name="Mine now")
    assert r.status_code == 404, r.text
    assert r.json()["error"]["code"] == "habit_not_found"
    assert (await _patch(client, auth_headers, 999_999, name="Nope")).status_code == 404
    assert (await _listed(client, auth_headers))[0]["name"] == "Read"


async def test_patch_keeps_the_marks(client, auth_headers):
    habit = (await _create(client, auth_headers)).json()
    url = f"/api/v1/habits/{habit['id']}/logs"
    for day in ("2026-01-05", "2026-01-06"):
        r = await client.post(url, params={"log_date": day}, headers=auth_headers)
        assert r.status_code == 201

    assert (await _patch(client, auth_headers, habit["id"], color="pink")).status_code == 200

    listed = (await _listed(client, auth_headers))[0]
    assert [log["log_date"] for log in listed["logs"]] == ["2026-01-05", "2026-01-06"]
