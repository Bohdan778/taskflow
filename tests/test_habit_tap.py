"""One-tap marks for the Telegram bot (#201): tap_habit adds a mark below the
habit's target and takes one back at it, in the same habit_logs as the web.
The clock is fixed at Wednesday 11 March 2026 in Kyiv."""

from datetime import UTC, date, datetime

import pytest
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import async_sessionmaker

from app.modules.habits import service as habits_service
from app.modules.habits.models import HabitLog
from app.modules.habits.service import HabitArchived, HabitNotFound, TapOutcome, tap_habit
from tests.habit_helpers import freeze_clock, mark, set_timezone

URL = "/api/v1/habits"
NOW = datetime(2026, 3, 11, 10, 0, tzinfo=UTC)
TODAY = date(2026, 3, 11)


@pytest.fixture(autouse=True)
async def kyiv(monkeypatch, client, auth_headers):
    freeze_clock(monkeypatch, NOW)
    await set_timezone(client, auth_headers, "Europe/Kyiv")


@pytest.fixture
def sessions(db_engine):
    return async_sessionmaker(db_engine, expire_on_commit=False)


async def _habit(client, headers, **fields) -> int:
    r = await client.post(URL, json={"name": "Read", **fields}, headers=headers)
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def _tap(sessions, user_id: int, habit_id: int, day: date = TODAY):
    async with sessions() as session:
        tap = await tap_habit(session, user_id, habit_id, day)
        await session.commit()
    return tap


async def _logs(sessions, habit_id: int) -> int:
    async with sessions() as session:
        return await session.scalar(
            select(func.count()).select_from(HabitLog).where(HabitLog.habit_id == habit_id)
        )


async def test_tap_marks_a_plain_habit_then_unmarks_it(client, auth_headers, user, sessions):
    habit_id = await _habit(client, auth_headers)

    first = await _tap(sessions, user["id"], habit_id)
    assert (first.outcome, first.count, first.target, first.name) == (
        TapOutcome.MARKED,
        1,
        1,
        "Read",
    )
    second = await _tap(sessions, user["id"], habit_id)
    assert (second.outcome, second.count) == (TapOutcome.UNMARKED, 0)
    assert await _logs(sessions, habit_id) == 0


async def test_tap_adds_one_up_to_the_target_then_takes_one_back(
    client, auth_headers, user, sessions
):
    habit_id = await _habit(client, auth_headers, target=3)

    taps = [await _tap(sessions, user["id"], habit_id) for _ in range(4)]

    assert [(t.outcome, t.count) for t in taps] == [
        (TapOutcome.MARKED, 1),
        (TapOutcome.MARKED, 2),
        (TapOutcome.MARKED, 3),
        (TapOutcome.UNMARKED, 2),
    ]


async def test_tap_is_the_same_mark_as_the_web(client, auth_headers, user, sessions):
    habit_id = await _habit(client, auth_headers)

    await _tap(sessions, user["id"], habit_id)
    r = await client.get(URL, headers=auth_headers)
    [habit] = r.json()
    assert habit["day"]["count"] == 1
    assert habit["day"]["done"] is True

    other_id = await _habit(client, auth_headers, name="Run")
    r = await mark(client, auth_headers, other_id)
    assert r.status_code == 201, r.text
    assert (await _tap(sessions, user["id"], other_id)).outcome is TapOutcome.UNMARKED


async def test_tap_on_an_archived_habit_raises_archived(client, auth_headers, user, sessions):
    habit_id = await _habit(client, auth_headers)
    r = await client.patch(f"{URL}/{habit_id}", json={"archived": True}, headers=auth_headers)
    assert r.status_code == 200, r.text

    with pytest.raises(HabitArchived):
        await _tap(sessions, user["id"], habit_id)
    assert await _logs(sessions, habit_id) == 0


async def test_tap_on_another_users_habit_raises_not_found(
    client, other_auth_headers, user, sessions
):
    habit_id = await _habit(client, other_auth_headers)

    with pytest.raises(HabitNotFound):
        await _tap(sessions, user["id"], habit_id)


async def test_tap_on_a_past_day_marks_that_day(client, auth_headers, user, sessions):
    habit_id = await _habit(client, auth_headers)

    await _tap(sessions, user["id"], habit_id, date(2026, 3, 10))

    async with sessions() as session:
        days = await session.scalars(select(HabitLog.log_date).where(HabitLog.habit_id == habit_id))
        assert list(days) == [date(2026, 3, 10)]


async def test_tap_on_a_future_day_is_refused(client, auth_headers, user, sessions):
    habit_id = await _habit(client, auth_headers)

    with pytest.raises(habits_service.FutureDate):
        await _tap(sessions, user["id"], habit_id, date(2026, 3, 12))
