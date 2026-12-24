"""The reminder to turn on two-step login (#404): shown to a user without
it, who can turn it on, until they close it; closed, it stays away for
REMINDER_PAUSE on every device, then comes back. A hint, not a demand:
nothing else changes without the second step."""

from datetime import UTC, datetime, timedelta

import pytest
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import async_sessionmaker

from app.core.config import settings
from app.modules.mfa import service
from app.modules.users.models import User
from tests.google_fake import KEY

API = "/api/v1"


@pytest.fixture
def sessions(db_engine):
    return async_sessionmaker(db_engine, expire_on_commit=False)


@pytest.fixture
def key(monkeypatch):
    monkeypatch.setattr(settings, "CREDENTIALS_ENCRYPTION_KEY", KEY)


async def _reminder(client, user) -> bool:
    r = await client.get(f"{API}/auth/mfa", headers=user["headers"])
    assert r.status_code == 200, r.text
    return r.json()["reminder"]


async def _dismiss(client, user):
    r = await client.post(f"{API}/auth/mfa/reminder/dismiss", headers=user["headers"])
    assert r.status_code == 204, r.text


async def _enable(client, user) -> str:
    r = await client.post(
        f"{API}/auth/mfa/setup", headers=user["headers"], json={"password": user["password"]}
    )
    assert r.status_code == 200, r.text
    secret = r.json()["secret"]
    code = service.code_at(secret, service.step_at(datetime.now(UTC)))
    r = await client.post(f"{API}/auth/mfa/enable", headers=user["headers"], json={"code": code})
    assert r.status_code == 200, r.text
    return secret


async def _dismissed_ago(sessions, user, ago: timedelta):
    async with sessions() as s:
        await s.execute(
            update(User)
            .where(User.id == user["id"])
            .values(mfa_reminder_dismissed_at=datetime.now(UTC) - ago)
        )
        await s.commit()


async def test_a_user_without_it_is_reminded(client, user, key):
    assert await _reminder(client, user) is True


async def test_a_user_with_it_on_is_not_reminded(client, user, key):
    await _enable(client, user)
    assert await _reminder(client, user) is False


async def test_no_reminder_when_the_server_cannot_set_it_up(client, user):
    """Without CREDENTIALS_ENCRYPTION_KEY the button would lead nowhere."""
    assert await _reminder(client, user) is False


async def test_no_reminder_for_a_user_without_a_password(client, user, key, sessions):
    """Google-only: no password to leak, and Google has its own second step."""
    async with sessions() as s:
        await s.execute(update(User).where(User.id == user["id"]).values(password_hash=None))
        await s.commit()
    assert await _reminder(client, user) is False


async def test_a_closed_reminder_stays_away(client, user, key, sessions):
    await _dismiss(client, user)
    assert await _reminder(client, user) is False
    async with sessions() as s:
        when = await s.scalar(select(User.mfa_reminder_dismissed_at).where(User.id == user["id"]))
    assert when is not None and datetime.now(UTC) - when < timedelta(minutes=1)


async def test_it_stays_away_until_the_pause_ends(client, user, key, sessions):
    await _dismissed_ago(sessions, user, service.REMINDER_PAUSE - timedelta(minutes=1))
    assert await _reminder(client, user) is False
    await _dismissed_ago(sessions, user, service.REMINDER_PAUSE + timedelta(minutes=1))
    assert await _reminder(client, user) is True


async def test_the_pause_is_thirty_days():
    assert service.REMINDER_PAUSE == timedelta(days=30)


async def test_closing_it_again_starts_a_new_pause(client, user, key, sessions):
    await _dismissed_ago(sessions, user, service.REMINDER_PAUSE + timedelta(days=1))
    await _dismiss(client, user)
    assert await _reminder(client, user) is False


async def test_closing_is_per_user(client, user, other_user, key):
    await _dismiss(client, user)
    assert await _reminder(client, other_user) is True


async def test_closing_takes_a_login(client):
    r = await client.post(f"{API}/auth/mfa/reminder/dismiss")
    assert r.status_code == 401


async def test_closing_it_with_it_on_does_no_harm(client, user, key):
    await _enable(client, user)
    await _dismiss(client, user)
    assert await _reminder(client, user) is False


async def test_turned_off_it_reminds_again(client, user, key):
    secret = await _enable(client, user)
    code = service.code_at(secret, service.step_at(datetime.now(UTC)) + 1)
    r = await client.post(f"{API}/auth/mfa/disable", headers=user["headers"], json={"code": code})
    assert r.status_code == 204, r.text
    assert await _reminder(client, user) is True


async def test_login_does_not_change_without_it(client, user, key):
    """A hint, not a demand: the password alone still logs in."""
    r = await client.post(
        f"{API}/auth/login", json={"email": user["email"], "password": user["password"]}
    )
    assert r.status_code == 200
    assert "access_token" in r.json()
