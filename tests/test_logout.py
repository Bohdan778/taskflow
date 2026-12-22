"""Logging out on one device (#328) and hashing passwords again after login.

POST /auth/logout revokes the id (jti) of the token that calls it, until the
token would have expired; the user's other tokens, Telegram and Google
Calendar stay. Logging out everywhere is tests/test_password_change.py."""

from datetime import UTC, datetime, timedelta

import pytest
from argon2 import PasswordHasher
from sqlalchemy import text

from tests.test_password_change import (
    LOGIN,
    LOGOUT_ALL,
    ME,
    _bearer,
    _connect_google,
    _link_telegram,
    _linked_user,
    _second_device,
    sessions,  # noqa: F401  (a fixture)
)

LOGOUT = "/api/v1/auth/logout"


async def _revoked(db_engine) -> list[tuple[str, int, datetime]]:
    async with db_engine.connect() as conn:
        rows = await conn.execute(text("SELECT jti, user_id, expires_at FROM revoked_tokens"))
        return [tuple(row) for row in rows]


async def test_logging_out_ends_this_token(client, user):
    assert (await client.get(ME, headers=user["headers"])).status_code == 200

    r = await client.post(LOGOUT, headers=user["headers"])

    assert r.status_code == 204, r.text
    assert r.content == b""
    after = await client.get(ME, headers=user["headers"])
    assert after.status_code == 401
    assert after.json()["error"]["message"] == "Invalid or expired token"


async def test_logging_out_leaves_the_other_devices_logged_in(client, user):
    other_device = await _second_device(client, user)

    await client.post(LOGOUT, headers=user["headers"])

    assert (await client.get(ME, headers=other_device)).status_code == 200


async def test_after_logging_out_the_password_logs_in_again(client, user):
    await client.post(LOGOUT, headers=user["headers"])

    again = await client.post(LOGIN, json={"email": user["email"], "password": user["password"]})

    assert again.status_code == 200, again.text
    headers = _bearer(again.json()["access_token"])
    assert (await client.get(ME, headers=headers)).status_code == 200


async def test_a_logged_out_token_cannot_log_out_again(client, user):
    await client.post(LOGOUT, headers=user["headers"])

    for path in (LOGOUT, LOGOUT_ALL):
        assert (await client.post(path, headers=user["headers"])).status_code == 401


async def test_logging_out_needs_a_token(client, user):
    assert (await client.post(LOGOUT)).status_code == 401
    assert (await client.post(LOGOUT, headers=_bearer("not-a-token"))).status_code == 401


async def test_logging_out_leaves_other_users_logged_in(client, user, other_user):
    await client.post(LOGOUT, headers=user["headers"])

    assert (await client.get(ME, headers=other_user["headers"])).status_code == 200


async def test_the_revoked_id_is_kept_until_the_token_would_expire(client, user, db_engine):
    from app.core.config import settings

    before = datetime.now(UTC)
    await client.post(LOGOUT, headers=user["headers"])

    [(jti, user_id, expires_at)] = await _revoked(db_engine)
    assert user_id == user["id"]
    assert len(jti) == 22
    lifetime = timedelta(minutes=settings.ACCESS_TOKEN_EXPIRE_MINUTES)
    assert before < expires_at <= before + lifetime + timedelta(seconds=5)


async def test_a_logout_deletes_ids_of_tokens_expired_by_now(client, user, db_engine):
    """The table holds only tokens that could still be used."""
    async with db_engine.begin() as conn:
        await conn.execute(
            text(
                "INSERT INTO revoked_tokens (jti, user_id, expires_at) "
                "VALUES ('A' || repeat('x', 21), :id, now() - interval '1 second')"
            ),
            {"id": user["id"]},
        )

    await client.post(LOGOUT, headers=user["headers"])

    rows = await _revoked(db_engine)
    assert len(rows) == 1
    assert rows[0][0] != "A" + "x" * 21


async def test_a_logout_does_not_wait_for_rows_another_logout_deletes(client, user, db_engine):
    """Expired rows locked by a cleanup under way are left to it."""
    import asyncio

    stale = "B" + "x" * 21
    async with db_engine.begin() as conn:
        await conn.execute(
            text(
                "INSERT INTO revoked_tokens (jti, user_id, expires_at) "
                "VALUES (:jti, :id, now() - interval '1 second')"
            ),
            {"jti": stale, "id": user["id"]},
        )
    async with db_engine.connect() as other:
        await other.execute(
            text("SELECT jti FROM revoked_tokens WHERE jti = :jti FOR UPDATE"), {"jti": stale}
        )

        r = await asyncio.wait_for(client.post(LOGOUT, headers=user["headers"]), timeout=5)

        assert r.status_code == 204, r.text
        await other.rollback()
    assert stale in {row[0] for row in await _revoked(db_engine)}


async def test_revoked_ids_go_with_their_user(client, user, db_engine):
    await client.post(LOGOUT, headers=user["headers"])

    async with db_engine.begin() as conn:
        await conn.execute(text("DELETE FROM users WHERE id = :id"), {"id": user["id"]})

    assert await _revoked(db_engine) == []


async def test_logging_out_keeps_telegram_linked(client, user, sessions):  # noqa: F811
    """Unlike logging out everywhere (#313): this device ends, nothing else."""
    await _link_telegram(sessions, user["id"])

    await client.post(LOGOUT, headers=user["headers"])

    assert await _linked_user(sessions) == user["id"]


async def test_logging_out_keeps_google_calendar_connected(client, user, fake, db_engine):
    await _connect_google(client, user, fake)

    await client.post(LOGOUT, headers=user["headers"])

    assert fake.revoked == set()
    async with db_engine.connect() as conn:
        count = await conn.scalar(
            text("SELECT count(*) FROM integrations WHERE user_id = :id"), {"id": user["id"]}
        )
    assert count == 1


# --- hashing the password again after a login (#328) --------------------------


async def _stored_hash(db_engine, user_id: int) -> str:
    async with db_engine.connect() as conn:
        return await conn.scalar(
            text("SELECT password_hash FROM users WHERE id = :id"), {"id": user_id}
        )


@pytest.fixture
def stronger_hasher(monkeypatch):
    """Other Argon2 parameters than the ones the test users were hashed with
    (conftest's fast_password_hashing), as after raising them in a release."""
    import app.core.security as security

    hasher = PasswordHasher(time_cost=2, memory_cost=16, parallelism=1)
    monkeypatch.setattr(security, "ph", hasher)
    return hasher


async def test_a_login_hashes_an_old_password_hash_again(client, user, db_engine, stronger_hasher):
    old = await _stored_hash(db_engine, user["id"])
    assert stronger_hasher.check_needs_rehash(old)

    r = await client.post(LOGIN, json={"email": user["email"], "password": user["password"]})

    assert r.status_code == 200, r.text
    new = await _stored_hash(db_engine, user["id"])
    assert new != old
    assert not stronger_hasher.check_needs_rehash(new)
    assert stronger_hasher.verify(new, user["password"])


async def test_the_new_hash_keeps_the_sessions_and_the_password(
    client, user, db_engine, stronger_hasher
):
    """Hashing again changes neither the password nor the token version."""
    await client.post(LOGIN, json={"email": user["email"], "password": user["password"]})

    assert (await client.get(ME, headers=user["headers"])).status_code == 200
    again = await client.post(LOGIN, json={"email": user["email"], "password": user["password"]})
    assert again.status_code == 200, again.text


async def test_a_wrong_password_hashes_nothing_again(client, user, db_engine, stronger_hasher):
    old = await _stored_hash(db_engine, user["id"])

    r = await client.post(LOGIN, json={"email": user["email"], "password": "wrong-password"})

    assert r.status_code == 401
    assert await _stored_hash(db_engine, user["id"]) == old


async def test_a_current_hash_is_not_made_again(client, user, db_engine):
    old = await _stored_hash(db_engine, user["id"])

    await client.post(LOGIN, json={"email": user["email"], "password": user["password"]})

    assert await _stored_hash(db_engine, user["id"]) == old


async def test_hashing_again_keeps_a_password_changed_meanwhile(user, db_engine, sessions):  # noqa: F811
    """The new hash goes only over the hash the login checked: a password
    change committed in between stays."""
    from app.core.security import hash_password
    from app.modules.auth import service
    from app.modules.users.models import User

    async with sessions() as s:
        stale = await s.get(User, user["id"])
        assert stale is not None
        async with sessions() as other:
            changed = await hash_password("changed-password-789")
            await other.execute(
                text("UPDATE users SET password_hash = :h WHERE id = :id"),
                {"h": changed, "id": user["id"]},
            )
            await other.commit()
        await service._rehash(s, stale, user["password"])
        await s.commit()

    assert await _stored_hash(db_engine, user["id"]) == changed
