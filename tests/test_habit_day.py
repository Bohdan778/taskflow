"""GET /habits?date=: how each habit stands on a day, and streaks by the
habit's frequency (#263). The clock is fixed at Wednesday 11 March 2026 in
Kyiv (see fixed_clock below); weeks run Monday to Sunday, so that
week is 9 to 15 March."""

from datetime import UTC, date, datetime

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from app.modules.habits import service as habit_service
from tests.habit_helpers import freeze_clock, mark, set_timezone

# 00:30 on Wednesday 11 March in Kyiv, still Tuesday in UTC.
NOW = datetime(2026, 3, 10, 22, 30, tzinfo=UTC)


@pytest.fixture(autouse=True)
def fixed_clock(monkeypatch):
    freeze_clock(monkeypatch, NOW)


WORKDAYS = 0b0011111


async def _habit(client, headers, name="Read", **fields):
    r = await client.post("/api/v1/habits", json={"name": name, **fields}, headers=headers)
    assert r.status_code == 201, r.text
    return r.json()


async def _marked(client, headers, habit, *days):
    for day in days:
        assert (await mark(client, headers, habit["id"], day)).status_code == 201


async def _list(client, headers, day=None):
    params = {"date": day} if day else None
    r = await client.get("/api/v1/habits", params=params, headers=headers)
    assert r.status_code == 200, r.text
    return r.json()


async def test_day_is_the_users_today_by_default(client, auth_headers):
    await set_timezone(client, auth_headers, "Europe/Kyiv")
    habit = await _habit(client, auth_headers)
    await _marked(client, auth_headers, habit, "2026-03-09", "2026-03-11")

    [listed] = await _list(client, auth_headers)

    assert listed["day"] == {
        "date": "2026-03-11",
        "scheduled": True,
        "count": 1,
        "done": True,
        "week_done": 2,
        "week_target": 7,
    }


async def test_a_day_off_is_not_scheduled_and_its_mark_does_not_count(client, auth_headers):
    await set_timezone(client, auth_headers, "Europe/Kyiv")
    habit = await _habit(client, auth_headers, frequency_type="weekdays", frequency_value=WORKDAYS)
    # The week before: every workday of 2 to 6 March and Saturday 7 March.
    # This week: Monday and Tuesday.
    await _marked(
        client,
        auth_headers,
        habit,
        *(f"2026-03-0{day}" for day in range(2, 8)),
        "2026-03-09",
        "2026-03-10",
    )

    [wednesday] = await _list(client, auth_headers)
    [saturday] = await _list(client, auth_headers, "2026-03-07")

    assert wednesday["day"] == {
        "date": "2026-03-11",
        "scheduled": True,
        "count": 0,
        "done": False,
        "week_done": 2,
        "week_target": 5,
    }
    # Marked, but not due: 5 of 5, not 6.
    assert saturday["day"] == {
        "date": "2026-03-07",
        "scheduled": False,
        "count": 1,
        "done": True,
        "week_done": 5,
        "week_target": 5,
    }


async def test_a_weekly_count_habit_counts_its_week(client, auth_headers):
    await set_timezone(client, auth_headers, "Europe/Kyiv")
    habit = await _habit(client, auth_headers, frequency_type="weekly_count", frequency_value=3)
    # Sunday 8 March is the week before.
    await _marked(client, auth_headers, habit, "2026-03-08", "2026-03-09", "2026-03-10")

    [this_week] = await _list(client, auth_headers)
    [week_before] = await _list(client, auth_headers, "2026-03-08")

    assert this_week["day"] == {
        "date": "2026-03-11",
        "scheduled": True,
        "count": 0,
        "done": False,
        "week_done": 2,
        "week_target": 3,
    }
    assert (week_before["day"]["done"], week_before["day"]["week_done"]) == (True, 1)


async def test_the_day_does_not_move_the_streaks(client, auth_headers):
    """Streaks count up to the user's today whatever day was asked for."""
    await set_timezone(client, auth_headers, "Europe/Kyiv")
    habit = await _habit(client, auth_headers)
    await _marked(client, auth_headers, habit, "2026-03-01", "2026-03-10", "2026-03-11")

    [listed] = await _list(client, auth_headers, "2026-03-01")

    assert (listed["current_streak"], listed["longest_streak"]) == (2, 2)
    assert listed["day"]["done"] is True


async def test_a_bad_date_is_422(client, auth_headers):
    r = await client.get("/api/v1/habits", params={"date": "11.03.2026"}, headers=auth_headers)
    assert r.status_code == 422


async def test_streaks_skip_the_days_off_everywhere(client, auth_headers):
    """A Monday to Friday habit marked Friday 6, Monday 9 and Tuesday 10
    March has a streak of 3 on Wednesday: the weekend does not break it. The
    list, /stats and analytics agree."""
    await set_timezone(client, auth_headers, "Europe/Kyiv")
    habit = await _habit(client, auth_headers, frequency_type="weekdays", frequency_value=WORKDAYS)
    await _marked(client, auth_headers, habit, "2026-03-06", "2026-03-09", "2026-03-10")

    [listed] = await _list(client, auth_headers)
    stats = await client.get(f"/api/v1/habits/{habit['id']}/stats", headers=auth_headers)
    overview = await client.get("/api/v1/analytics/overview", headers=auth_headers)

    assert (listed["current_streak"], listed["longest_streak"]) == (3, 3)
    assert stats.json()["current_streak"] == 3
    assert overview.json()["best_current_streak"] == 3


async def test_a_weekly_count_streak_is_in_weeks(client, auth_headers):
    await set_timezone(client, auth_headers, "Europe/Kyiv")
    habit = await _habit(client, auth_headers, frequency_type="weekly_count", frequency_value=2)
    # Two weeks with 2 marks each; this week has 1 so far.
    await _marked(
        client,
        auth_headers,
        habit,
        "2026-02-24",
        "2026-02-27",
        "2026-03-02",
        "2026-03-08",
        "2026-03-09",
    )

    [listed] = await _list(client, auth_headers)

    assert (listed["current_streak"], listed["longest_streak"]) == (2, 2)


async def test_habits_for_day_serves_callers_outside_http(client, user, db_engine):
    """The bot (#201) lists the same habits the Today tab does."""
    await set_timezone(client, user["headers"], "Europe/Kyiv")
    habit = await _habit(client, user["headers"])
    await _marked(client, user["headers"], habit, "2026-03-11")

    async with AsyncSession(db_engine, expire_on_commit=False) as session:
        today = await habit_service.habits_for_day(session, user["id"])
        tuesday = await habit_service.habits_for_day(session, user["id"], date(2026, 3, 10))

    assert (today[0].day.date, today[0].day.done) == (date(2026, 3, 11), True)
    assert (tuesday[0].day.date, tuesday[0].day.done) == (date(2026, 3, 10), False)


async def test_a_mark_before_2000_is_refused(client, auth_headers):
    habit = await _habit(client, auth_headers)

    r = await mark(client, auth_headers, habit["id"], "1999-12-31")

    assert r.status_code == 400
    assert (await mark(client, auth_headers, habit["id"], "2000-01-01")).status_code == 201


@pytest.mark.parametrize("day", ["1999-12-31", "2101-01-01", "9999-12-31"])
async def test_a_date_out_of_range_is_422(client, auth_headers, day):
    await _habit(client, auth_headers)

    r = await client.get("/api/v1/habits", params={"date": day}, headers=auth_headers)

    assert r.status_code == 422


async def test_streaks_say_their_unit(client, auth_headers):
    """A weekly_count streak is in weeks: every answer with a streak says
    which, and the best current streak compares day streaks only, so 3
    weeks do not lose to 4 days or pass for 3 days."""
    await set_timezone(client, auth_headers, "Europe/Kyiv")
    read = await _habit(client, auth_headers, "Read")
    swim = await _habit(
        client, auth_headers, "Swim", frequency_type="weekly_count", frequency_value=1
    )
    await _marked(client, auth_headers, read, "2026-03-09", "2026-03-10")
    await _marked(client, auth_headers, swim, "2026-02-23", "2026-03-02", "2026-03-09")

    listed = await _list(client, auth_headers)
    stats = await client.get(f"/api/v1/habits/{swim['id']}/stats", headers=auth_headers)
    period = await client.get(
        "/api/v1/analytics/period", params={"period": "week"}, headers=auth_headers
    )
    overview = await client.get("/api/v1/analytics/overview", headers=auth_headers)

    assert [(h["name"], h["current_streak"], h["streak_unit"]) for h in listed] == [
        ("Read", 2, "day"),
        ("Swim", 3, "week"),
    ]
    assert (stats.json()["current_streak"], stats.json()["streak_unit"]) == (3, "week")
    assert [(h["name"], h["streak_unit"]) for h in period.json()["habits"]] == [
        ("Read", "day"),
        ("Swim", "week"),
    ]
    assert overview.json()["best_current_streak"] == 2


async def test_a_new_frequency_recounts_the_marks(client, auth_headers):
    """A frequency changed after marks exist recounts the streaks and the
    week by the new schedule (plan, review focus)."""
    await set_timezone(client, auth_headers, "Europe/Kyiv")
    habit = await _habit(client, auth_headers)
    await _marked(client, auth_headers, habit, *(f"2026-03-{day:02}" for day in range(2, 11)))

    async def patched(**frequency):
        r = await client.patch(
            f"/api/v1/habits/{habit['id']}", json=frequency, headers=auth_headers
        )
        assert r.status_code == 200, r.text
        [listed] = await _list(client, auth_headers)
        return listed["current_streak"], listed["longest_streak"], listed["day"]["week_target"]

    [daily] = await _list(client, auth_headers)
    assert (daily["current_streak"], daily["longest_streak"]) == (9, 9)
    # 2 to 8 March has 7 marks; this week 2 so far, not yet 3.
    assert await patched(frequency_type="weekly_count", frequency_value=3) == (1, 1, 3)
    # The weekend marks no longer count: 2 to 6 and 9, 10 March.
    assert await patched(frequency_type="weekdays", frequency_value=WORKDAYS) == (7, 7, 5)
    assert await patched(frequency_type="daily", frequency_value=None) == (9, 9, 7)


async def test_the_week_turns_on_the_users_monday(client, auth_headers, monkeypatch):
    """At 00:30 on Monday 16 March in Kyiv, Sunday 15 March in UTC, the
    user's week is the new one: last week's marks are not this week's, and
    a 3-a-week streak that met last week still holds."""
    freeze_clock(monkeypatch, datetime(2026, 3, 15, 22, 30, tzinfo=UTC))
    await set_timezone(client, auth_headers, "Europe/Kyiv")
    habit = await _habit(client, auth_headers, frequency_type="weekly_count", frequency_value=3)
    await _marked(client, auth_headers, habit, "2026-03-13", "2026-03-14", "2026-03-15")

    [listed] = await _list(client, auth_headers)

    assert listed["day"]["date"] == "2026-03-16"
    assert listed["day"]["week_done"] == 0
    assert (listed["current_streak"], listed["longest_streak"]) == (1, 1)
    # Today is Monday: a mark for it counts in the new week.
    assert (await mark(client, auth_headers, habit["id"])).json()["log_date"] == "2026-03-16"
