"""Helpers for habit tests: a fixed clock for the user's today, the user's
timezone, a mark."""

from datetime import datetime

from app.modules.users import service as user_service


def freeze_clock(monkeypatch, now: datetime) -> None:
    """The user's today is read from `now` (an aware datetime)."""

    class FixedClock(datetime):
        @classmethod
        def now(cls, tz=None):
            return now.astimezone(tz) if tz is not None else now.replace(tzinfo=None)

    monkeypatch.setattr(user_service, "datetime", FixedClock)


async def set_timezone(client, headers, tz: str) -> None:
    r = await client.patch("/api/v1/users/me/settings", json={"timezone": tz}, headers=headers)
    assert r.status_code == 200, r.text


async def mark(client, headers, habit_id: int, day: str | None = None):
    params = {"log_date": day} if day else None
    return await client.post(f"/api/v1/habits/{habit_id}/logs", params=params, headers=headers)
