"""GET /habits/history (#263): each habit's marks over a period, for the
History tab's heatmap, and how much of its last 30 days it kept. The clock
is fixed at Wednesday 11 March 2026 in Kyiv."""

from datetime import UTC, date, datetime, timedelta

import pytest
from sqlalchemy import text

from tests.habit_helpers import freeze_clock, mark, set_timezone

URL = "/api/v1/habits"
# 00:30 on Wednesday 11 March in Kyiv, still Tuesday in UTC.
NOW = datetime(2026, 3, 10, 22, 30, tzinfo=UTC)
TODAY = date(2026, 3, 11)


@pytest.fixture(autouse=True)
async def kyiv(monkeypatch, client, auth_headers):
    freeze_clock(monkeypatch, NOW)
    await set_timezone(client, auth_headers, "Europe/Kyiv")


async def _habit(client, headers, db_engine, made: str = "2026-01-01T12:00:00Z", **fields) -> int:
    r = await client.post(URL, json={"name": "Read", **fields}, headers=headers)
    assert r.status_code == 201, r.text
    habit_id = r.json()["id"]
    async with db_engine.begin() as conn:
        await conn.execute(
            text("UPDATE habits SET created_at = :made WHERE id = :id"),
            {"made": datetime.fromisoformat(made), "id": habit_id},
        )
    return habit_id


async def _mark(client, headers, habit_id: int, *days: date, times: int = 1) -> None:
    for day in days:
        for _ in range(times):
            r = await mark(client, headers, habit_id, day.isoformat())
            assert r.status_code == 201, r.text


async def _history(client, headers, **params) -> dict:
    r = await client.get(f"{URL}/history", params=params, headers=headers)
    assert r.status_code == 200, r.text
    return r.json()


def _ago(days: int) -> date:
    return TODAY - timedelta(days=days)


async def test_the_default_period_is_20_weeks_up_to_today(client, auth_headers, db_engine):
    habit_id = await _habit(client, auth_headers, db_engine)
    # Monday 27 October 2025 starts the 20th week back; the 26th is before it.
    await _mark(client, auth_headers, habit_id, date(2025, 10, 26), date(2025, 10, 27), TODAY)

    page = await _history(client, auth_headers)

    assert page["start"] == "2025-10-27"
    assert page["end"] == "2026-03-11"
    [habit] = page["habits"]
    assert habit["habit_id"] == habit_id
    assert habit["days"] == [
        {"date": "2025-10-27", "count": 1},
        {"date": "2026-03-11", "count": 1},
    ]


async def test_a_period_is_asked_for_with_from_and_to(client, auth_headers, db_engine):
    habit_id = await _habit(client, auth_headers, db_engine)
    await _mark(client, auth_headers, habit_id, _ago(3), _ago(2), _ago(1))

    page = await _history(
        client, auth_headers, **{"from": _ago(2).isoformat(), "to": _ago(2).isoformat()}
    )

    assert (page["start"], page["end"]) == (_ago(2).isoformat(),) * 2
    assert page["habits"][0]["days"] == [{"date": _ago(2).isoformat(), "count": 1}]


@pytest.mark.parametrize(
    "start, end",
    [
        ("2026-03-11", "2026-03-10"),  # ends before it starts
        ("2025-03-04", "2026-03-11"),  # longer than 53 weeks
        ("1999-12-31", "2000-01-02"),  # before the first day
    ],
)
async def test_a_period_that_does_not_fit_is_422(client, auth_headers, start, end):
    r = await client.get(f"{URL}/history", params={"from": start, "to": end}, headers=auth_headers)
    assert r.status_code == 422, r.text


async def test_a_quantity_habit_shows_each_days_count(client, auth_headers, db_engine):
    habit_id = await _habit(client, auth_headers, db_engine, target=8)
    await _mark(client, auth_headers, habit_id, _ago(1), times=3)
    await _mark(client, auth_headers, habit_id, _ago(2), times=8)

    [habit] = (await _history(client, auth_headers))["habits"]

    assert habit["days"] == [
        {"date": _ago(2).isoformat(), "count": 8},
        {"date": _ago(1).isoformat(), "count": 3},
    ]
    # Only the day that reached 8 counts as done.
    assert (habit["done_30d"], habit["due_30d"]) == (1, 29)


async def test_archived_habits_and_other_users_habits_are_left_out(
    client, auth_headers, db_engine, other_auth_headers
):
    kept = await _habit(client, auth_headers, db_engine)
    archived = await _habit(client, auth_headers, db_engine, name="Old")
    r = await client.patch(f"{URL}/{archived}", json={"archived": True}, headers=auth_headers)
    assert r.status_code == 200, r.text
    r = await client.post(URL, json={"name": "Theirs"}, headers=other_auth_headers)
    assert r.status_code == 201, r.text

    page = await _history(client, auth_headers)

    assert [h["habit_id"] for h in page["habits"]] == [kept]


async def test_a_daily_habit_keeps_the_days_done_of_the_last_30(client, auth_headers, db_engine):
    habit_id = await _habit(client, auth_headers, db_engine)
    await _mark(client, auth_headers, habit_id, *(_ago(n) for n in range(1, 11)), _ago(40))

    [habit] = (await _history(client, auth_headers))["habits"]
    # Today is not over: not done yet, it is not counted as missed.
    assert (habit["done_30d"], habit["due_30d"]) == (10, 29)

    await _mark(client, auth_headers, habit_id, TODAY)
    [habit] = (await _history(client, auth_headers))["habits"]
    assert (habit["done_30d"], habit["due_30d"]) == (11, 30)


async def test_days_before_a_habit_was_made_are_not_due(client, auth_headers, db_engine):
    # Made on Sunday 8 March in Kyiv: the 8th, 9th and 10th were due.
    habit_id = await _habit(client, auth_headers, db_engine, made="2026-03-08T08:00:00Z")
    await _mark(client, auth_headers, habit_id, _ago(1))

    [habit] = (await _history(client, auth_headers))["habits"]
    assert (habit["done_30d"], habit["due_30d"]) == (1, 3)


async def test_a_mark_before_the_habit_was_made_starts_its_due_days(
    client, auth_headers, db_engine
):
    habit_id = await _habit(client, auth_headers, db_engine, made="2026-03-08T08:00:00Z")
    await _mark(client, auth_headers, habit_id, _ago(5))

    [habit] = (await _history(client, auth_headers))["habits"]
    assert (habit["done_30d"], habit["due_30d"]) == (1, 5)


async def test_a_habit_made_today_has_nothing_due_yet(client, auth_headers, db_engine):
    await _habit(client, auth_headers, db_engine, made="2026-03-10T23:00:00Z")

    [habit] = (await _history(client, auth_headers))["habits"]
    assert (habit["done_30d"], habit["due_30d"]) == (0, 0)


async def test_set_days_count_only_the_days_due(client, auth_headers, db_engine):
    # Monday to Friday. From Tuesday 10 February to Tuesday 10 March there
    # are 21 weekdays; today, Wednesday, is not done yet.
    habit_id = await _habit(
        client, auth_headers, db_engine, frequency_type="weekdays", frequency_value=0b0011111
    )
    saturday, monday = date(2026, 3, 7), date(2026, 3, 9)
    await _mark(client, auth_headers, habit_id, saturday, monday, _ago(1))

    [habit] = (await _history(client, auth_headers))["habits"]
    assert (habit["done_30d"], habit["due_30d"]) == (2, 21)


async def test_n_times_a_week_counts_the_marks_each_week_needs(client, auth_headers, db_engine):
    # 3 times a week. Weeks starting in the last 30 days: 16 and 23 February,
    # 2 March, and this week (9 March), still under way.
    habit_id = await _habit(
        client, auth_headers, db_engine, frequency_type="weekly_count", frequency_value=3
    )
    feb16 = date(2026, 2, 16)
    await _mark(client, auth_headers, habit_id, *(feb16 + timedelta(days=n) for n in range(4)))
    await _mark(client, auth_headers, habit_id, date(2026, 2, 24), date(2026, 3, 9))

    [habit] = (await _history(client, auth_headers))["habits"]
    # 3 of 3, 1 of 3, 0 of 3; this week, short of 3 so far, not yet.
    assert (habit["done_30d"], habit["due_30d"]) == (4, 9)

    await _mark(client, auth_headers, habit_id, date(2026, 3, 10), TODAY)
    [habit] = (await _history(client, auth_headers))["habits"]
    assert (habit["done_30d"], habit["due_30d"]) == (7, 12)


async def test_a_period_of_53_weeks_is_the_longest(client, auth_headers, db_engine):
    await _habit(client, auth_headers, db_engine)
    start = TODAY - timedelta(days=53 * 7 - 1)

    page = await _history(client, auth_headers, **{"from": start.isoformat()})

    assert (page["start"], page["end"]) == (start.isoformat(), TODAY.isoformat())


async def test_with_only_to_the_period_is_the_20_weeks_up_to_it(client, auth_headers, db_engine):
    # Sunday 1 June 2025: its week starts on Monday 26 May, 19 weeks after
    # Monday 13 January.
    await _habit(client, auth_headers, db_engine)

    page = await _history(client, auth_headers, to="2025-06-01")

    assert (page["start"], page["end"]) == ("2025-01-13", "2025-06-01")


async def test_set_days_count_from_the_day_the_habit_was_made(client, auth_headers, db_engine):
    # Monday to Friday, made on Wednesday 4 March in Kyiv: the 4th, 5th, 6th,
    # 9th and 10th were due.
    habit_id = await _habit(
        client,
        auth_headers,
        db_engine,
        made="2026-03-04T08:00:00Z",
        frequency_type="weekdays",
        frequency_value=0b0011111,
    )
    await _mark(client, auth_headers, habit_id, date(2026, 3, 9))

    [habit] = (await _history(client, auth_headers))["habits"]
    assert (habit["done_30d"], habit["due_30d"]) == (1, 5)
