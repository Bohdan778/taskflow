from datetime import UTC, date, datetime, timedelta

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

import app.modules.habits.service as habit_service
import app.modules.users.service as user_service


async def _create_habit(client, headers, name="Read"):
    r = await client.post("/api/v1/habits", json={"name": name}, headers=headers)
    assert r.status_code == 201
    return r.json()


async def test_habit_log_and_stats(client, auth_headers):
    habit = await _create_habit(client, auth_headers)
    today = datetime.now(UTC).date()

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
        "streak_unit": "day",
        "done_today": True,
    }

    listed = await client.get("/api/v1/habits", headers=auth_headers)
    assert len(listed.json()[0]["logs"]) == 2


async def test_habit_log_rejects_duplicate_and_future_date(client, auth_headers):
    habit = await _create_habit(client, auth_headers)
    url = f"/api/v1/habits/{habit['id']}/logs"

    assert (await client.post(url, headers=auth_headers)).status_code == 201
    assert (await client.post(url, headers=auth_headers)).status_code == 409

    future = (datetime.now(UTC).date() + timedelta(days=1)).isoformat()
    r = await client.post(url, params={"log_date": future}, headers=auth_headers)
    assert r.status_code == 400


async def test_habit_delete_and_isolation(client, auth_headers, other_auth_headers):
    habit = await _create_habit(client, auth_headers)
    url = f"/api/v1/habits/{habit['id']}"

    assert (await client.get(f"{url}/stats", headers=other_auth_headers)).status_code == 404
    assert (await client.delete(url, headers=other_auth_headers)).status_code == 404

    assert (await client.delete(url, headers=auth_headers)).status_code == 204
    assert (await client.get("/api/v1/habits", headers=auth_headers)).json() == []


# "Today" is the user's, in the timezone from their settings (#28). The clock
# reads 22:30 UTC on 10 March 2026: already 11 March in Kyiv (UTC+2), still
# 10 March in UTC and in Pago Pago (UTC-11), where it is 11:30.
NOW = datetime(2026, 3, 10, 22, 30, tzinfo=UTC)


class FixedClock(datetime):
    @classmethod
    def now(cls, tz=None):
        return NOW.astimezone(tz) if tz is not None else NOW.replace(tzinfo=None)


@pytest.fixture
def fixed_clock(monkeypatch):
    monkeypatch.setattr(user_service, "datetime", FixedClock)


async def _set_timezone(client, headers, tz):
    r = await client.patch("/api/v1/users/me/settings", json={"timezone": tz}, headers=headers)
    assert r.status_code == 200, r.text


async def _mark(client, headers, habit_id, day=None):
    params = {"log_date": day} if day else None
    return await client.post(f"/api/v1/habits/{habit_id}/logs", params=params, headers=headers)


async def test_mark_without_a_date_is_for_the_users_today(client, auth_headers, fixed_clock):
    await _set_timezone(client, auth_headers, "Europe/Kyiv")
    habit = await _create_habit(client, auth_headers)

    r = await _mark(client, auth_headers, habit["id"])

    assert r.status_code == 201, r.text
    assert r.json()["log_date"] == "2026-03-11"


async def test_a_day_after_the_users_today_is_in_the_future(client, auth_headers, fixed_clock):
    await _set_timezone(client, auth_headers, "Pacific/Pago_Pago")
    habit = await _create_habit(client, auth_headers)

    assert (await _mark(client, auth_headers, habit["id"], "2026-03-10")).status_code == 201
    assert (await _mark(client, auth_headers, habit["id"], "2026-03-11")).status_code == 400


async def test_streak_counts_up_to_the_users_today(client, auth_headers, fixed_clock):
    await _set_timezone(client, auth_headers, "Europe/Kyiv")
    habit = await _create_habit(client, auth_headers)
    for day in ("2026-03-09", "2026-03-10", "2026-03-11"):
        assert (await _mark(client, auth_headers, habit["id"], day)).status_code == 201

    stats = await client.get(f"/api/v1/habits/{habit['id']}/stats", headers=auth_headers)
    assert stats.json()["current_streak"] == 3
    assert stats.json()["done_today"] is True

    overview = await client.get("/api/v1/analytics/overview", headers=auth_headers)
    assert overview.json()["best_current_streak"] == 3


async def test_habit_list_gives_each_habits_streaks(client, auth_headers, fixed_clock):
    # Kyiv's today is 11 March: the screen gets every habit's streaks in one
    # request instead of a /stats request per habit (#178).
    await _set_timezone(client, auth_headers, "Europe/Kyiv")
    read = await _create_habit(client, auth_headers, "Read")
    run = await _create_habit(client, auth_headers, "Run")
    await _create_habit(client, auth_headers, "Swim")
    for day in ("2026-03-01", "2026-03-02", "2026-03-03", "2026-03-10", "2026-03-11"):
        assert (await _mark(client, auth_headers, read["id"], day)).status_code == 201
    # Not yet marked today: the streak up to yesterday still counts.
    for day in ("2026-03-09", "2026-03-10"):
        assert (await _mark(client, auth_headers, run["id"], day)).status_code == 201

    listed = await client.get("/api/v1/habits", headers=auth_headers)

    assert [(h["name"], h["current_streak"], h["longest_streak"]) for h in listed.json()] == [
        ("Read", 2, 3),
        ("Run", 2, 2),
        ("Swim", 0, 0),
    ]


async def _unmark(client, headers, habit_id, day=None):
    params = {"log_date": day} if day else None
    return await client.delete(f"/api/v1/habits/{habit_id}/logs", params=params, headers=headers)


async def test_unmark_cancels_the_mark_of_that_day(client, auth_headers):
    habit = await _create_habit(client, auth_headers)
    for day in ("2026-01-05", "2026-01-06"):
        assert (await _mark(client, auth_headers, habit["id"], day)).status_code == 201

    r = await _unmark(client, auth_headers, habit["id"], "2026-01-05")

    assert r.status_code == 204, r.text
    listed = (await client.get("/api/v1/habits", headers=auth_headers)).json()
    assert [log["log_date"] for log in listed[0]["logs"]] == ["2026-01-06"]
    # Marking the day again works once it is cancelled.
    assert (await _mark(client, auth_headers, habit["id"], "2026-01-05")).status_code == 201


async def test_unmark_without_a_date_is_for_the_users_today(client, auth_headers, fixed_clock):
    await _set_timezone(client, auth_headers, "Europe/Kyiv")
    habit = await _create_habit(client, auth_headers)
    assert (await _mark(client, auth_headers, habit["id"], "2026-03-11")).status_code == 201

    assert (await _unmark(client, auth_headers, habit["id"])).status_code == 204

    stats = await client.get(f"/api/v1/habits/{habit['id']}/stats", headers=auth_headers)
    assert stats.json()["done_today"] is False


async def test_unmark_of_a_day_not_marked_is_404(client, auth_headers):
    habit = await _create_habit(client, auth_headers)

    r = await _unmark(client, auth_headers, habit["id"], "2026-01-05")

    assert r.status_code == 404, r.text
    assert r.json()["error"] == {
        "code": "mark_not_found",
        "message": "Mark not found",
        "details": None,
    }


async def test_unmark_on_another_users_habit_is_404(client, auth_headers, other_auth_headers):
    habit = await _create_habit(client, auth_headers)
    assert (await _mark(client, auth_headers, habit["id"], "2026-01-05")).status_code == 201

    r = await _unmark(client, other_auth_headers, habit["id"], "2026-01-05")

    assert r.status_code == 404, r.text
    assert r.json()["error"] == {
        "code": "habit_not_found",
        "message": "Habit not found",
        "details": None,
    }
    listed = (await client.get("/api/v1/habits", headers=auth_headers)).json()
    assert len(listed[0]["logs"]) == 1


async def test_service_callers_get_the_users_today_too(client, user, db_engine, fixed_clock):
    """A caller outside HTTP (the bot, AI tools) uses the same service and must
    not have to know the user's timezone (#99)."""
    await _set_timezone(client, user["headers"], "Europe/Kyiv")
    habit = await _create_habit(client, user["headers"])

    async with AsyncSession(db_engine, expire_on_commit=False) as session:
        log = await habit_service.log_habit(session, user["id"], habit["id"])
        stats = await habit_service.habit_stats(session, user["id"], habit["id"])
        await session.commit()

    assert log.log_date == date(2026, 3, 11)
    assert stats.done_today is True
    assert stats.current_streak == 1


async def test_habit_streaks_count_up_to_the_given_today(client, user, db_engine):
    """The one place that turns habits into streaks (#181): it counts up to
    the today it is given, so analytics can read the clock once for a whole
    answer, and it keeps a habit with no marks."""
    read = await _create_habit(client, user["headers"], "Read")
    await _create_habit(client, user["headers"], "Swim")
    for day in ("2026-03-09", "2026-03-10", "2026-03-11"):
        assert (await _mark(client, user["headers"], read["id"], day)).status_code == 201

    async with AsyncSession(db_engine, expire_on_commit=False) as session:
        # 12 March not marked yet: the streak up to the 11th still counts.
        on_12th = await habit_service.habit_streaks(session, user["id"], date(2026, 3, 12))
        # 13 March: the 12th was missed, the streak is over.
        on_13th = await habit_service.habit_streaks(session, user["id"], date(2026, 3, 13))

    assert [(s.habit.name, s.current, s.longest) for s in on_12th] == [
        ("Read", 3, 3),
        ("Swim", 0, 0),
    ]
    assert [(s.habit.name, s.current, s.longest) for s in on_13th] == [
        ("Read", 0, 3),
        ("Swim", 0, 0),
    ]


async def test_habit_created_at_is_an_instant_with_its_offset(client, auth_headers):
    """created_at carries its offset like every other time in the API, and
    it is the moment the habit was made, not the database server's local
    time read as if it had no zone (#183)."""
    before = datetime.now(UTC)
    habit = await _create_habit(client, auth_headers)
    listed = (await client.get("/api/v1/habits", headers=auth_headers)).json()

    for value in (habit["created_at"], listed[0]["created_at"]):
        created = datetime.fromisoformat(value)
        assert created.tzinfo is not None, f"{value} has no timezone"
        assert abs(created - before) < timedelta(minutes=1)


async def test_habit_logs_come_by_date(client, auth_headers):
    """Marks come back by day, whatever order they were added in (#183)."""
    habit = await _create_habit(client, auth_headers)
    for day in ("2026-03-07", "2026-03-08", "2026-03-01", "2026-03-02"):
        assert (await _mark(client, auth_headers, habit["id"], day)).status_code == 201

    listed = (await client.get("/api/v1/habits", headers=auth_headers)).json()

    assert [log["log_date"] for log in listed[0]["logs"]] == [
        "2026-03-01",
        "2026-03-02",
        "2026-03-07",
        "2026-03-08",
    ]
