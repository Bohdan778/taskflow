"""Changing the password and logging out everywhere (#237).

A token carries the user's token version ("ver"); both actions raise the
version, so every token issued before stops working at once, on every device.
"""

import httpx
import pytest
from sqlalchemy import text

from app.main import app

API = "/api/v1"
CHANGE = f"{API}/auth/change-password"
LOGOUT_ALL = f"{API}/auth/logout-all"
LOGIN = f"{API}/auth/login"
ME = f"{API}/users/me"
NEW_PASSWORD = "new-password-456"


def _bearer(token: str) -> dict:
    return {"Authorization": f"Bearer {token}"}


async def _login(client, email: str, password: str) -> httpx.Response:
    return await client.post(LOGIN, json={"email": email, "password": password})


async def _second_device(client, user) -> dict:
    """Headers of another login of the same user, as from another device."""
    r = await _login(client, user["email"], user["password"])
    assert r.status_code == 200, r.text
    return _bearer(r.json()["access_token"])


async def _change(client, headers, current: str, new: str = NEW_PASSWORD) -> httpx.Response:
    return await client.post(
        CHANGE, json={"current_password": current, "new_password": new}, headers=headers
    )


# --- change password ----------------------------------------------------------


async def test_changing_the_password_returns_a_token_that_works(client, user):
    r = await _change(client, user["headers"], user["password"])

    assert r.status_code == 200, r.text
    body = r.json()
    assert body["token_type"] == "bearer"
    me = await client.get(ME, headers=_bearer(body["access_token"]))
    assert me.status_code == 200
    assert me.json()["id"] == user["id"]


async def test_after_a_password_change_old_tokens_no_longer_work(client, user):
    other_device = await _second_device(client, user)

    assert (await _change(client, user["headers"], user["password"])).status_code == 200

    for headers in (user["headers"], other_device):
        r = await client.get(ME, headers=headers)
        assert r.status_code == 401, r.text
        assert r.json()["error"]["code"] == "unauthorized"


async def test_after_a_password_change_only_the_new_password_logs_in(client, user):
    assert (await _change(client, user["headers"], user["password"])).status_code == 200

    assert (await _login(client, user["email"], user["password"])).status_code == 401
    assert (await _login(client, user["email"], NEW_PASSWORD)).status_code == 200


async def test_a_wrong_current_password_changes_nothing(client, user):
    r = await _change(client, user["headers"], "not-my-password")

    # Not 401: the token is fine, and a 401 would end the session in the app.
    assert r.status_code == 400, r.text
    assert r.json()["error"]["code"] == "wrong_password"
    assert (await client.get(ME, headers=user["headers"])).status_code == 200
    assert (await _login(client, user["email"], user["password"])).status_code == 200
    assert (await _login(client, user["email"], NEW_PASSWORD)).status_code == 401


@pytest.mark.parametrize(
    "body",
    [
        {"current_password": "tram-violet-36", "new_password": "short"},
        {"current_password": "tram-violet-36", "new_password": "x" * 129},
        {"current_password": "tram-violet-36"},
        {"new_password": NEW_PASSWORD},
    ],
    ids=["new too short", "new too long", "no new", "no current"],
)
async def test_an_invalid_request_is_refused_and_changes_nothing(client, user, body):
    r = await client.post(CHANGE, json=body, headers=user["headers"])

    assert r.status_code == 422, r.text
    assert (await client.get(ME, headers=user["headers"])).status_code == 200
    assert (await _login(client, user["email"], user["password"])).status_code == 200


async def test_changing_the_password_needs_a_token(client, user):
    r = await client.post(
        CHANGE, json={"current_password": user["password"], "new_password": NEW_PASSWORD}
    )

    assert r.status_code == 401
    assert (await _login(client, user["email"], user["password"])).status_code == 200


async def test_a_token_changes_only_its_own_users_password(client, user, other_user):
    """The other user's token and the right current password of this user:
    the request is about the token's user, whose password this is not."""
    r = await _change(client, other_user["headers"], user["password"])

    # Both users have the same password in the fixtures, so it does change:
    # the other user's, never this one's.
    assert r.status_code == 200, r.text
    assert (await _login(client, user["email"], user["password"])).status_code == 200
    assert (await client.get(ME, headers=user["headers"])).status_code == 200
    assert (await _login(client, other_user["email"], NEW_PASSWORD)).status_code == 200


async def test_one_users_password_change_leaves_others_logged_in(client, user, other_user):
    assert (await _change(client, user["headers"], user["password"])).status_code == 200

    r = await client.get(ME, headers=other_user["headers"])
    assert r.status_code == 200
    assert r.json()["id"] == other_user["id"]


async def test_the_new_password_is_stored_hashed(client, user, db_engine):
    assert (await _change(client, user["headers"], user["password"])).status_code == 200

    async with db_engine.connect() as conn:
        stored = await conn.scalar(
            text("SELECT password_hash FROM users WHERE id = :id"), {"id": user["id"]}
        )
    assert NEW_PASSWORD not in stored
    assert stored.startswith("$argon2")


async def test_a_change_from_a_session_ended_meanwhile_changes_nothing(
    client, user, db_engine, monkeypatch
):
    """The token is checked when the request starts. If another request ends
    every session while this one checks the current password, this one must
    not set its password after all."""
    from app.core import security
    from app.modules.auth import service

    async def verify_while_another_change_lands(password_hash, password):
        async with db_engine.begin() as conn:
            await conn.execute(
                text("UPDATE users SET token_version = token_version + 1 WHERE id = :id"),
                {"id": user["id"]},
            )
        return await security.verify_password(password_hash, password)

    monkeypatch.setattr(service, "verify_password", verify_while_another_change_lands)

    r = await _change(client, user["headers"], user["password"])

    assert r.status_code == 401, r.text
    assert r.json()["error"]["code"] == "unauthorized"
    monkeypatch.undo()
    assert (await _login(client, user["email"], user["password"])).status_code == 200
    assert (await _login(client, user["email"], NEW_PASSWORD)).status_code == 401


# --- log out everywhere ------------------------------------------------------


async def test_logging_out_everywhere_ends_every_session(client, user):
    other_device = await _second_device(client, user)

    r = await client.post(LOGOUT_ALL, headers=user["headers"])

    assert r.status_code == 204, r.text
    for headers in (user["headers"], other_device):
        assert (await client.get(ME, headers=headers)).status_code == 401


async def test_after_logging_out_everywhere_the_password_still_logs_in(client, user):
    assert (await client.post(LOGOUT_ALL, headers=user["headers"])).status_code == 204

    r = await _login(client, user["email"], user["password"])

    assert r.status_code == 200
    assert (await client.get(ME, headers=_bearer(r.json()["access_token"]))).status_code == 200


async def test_logging_out_everywhere_needs_a_token(client, user):
    assert (await client.post(LOGOUT_ALL)).status_code == 401
    assert (await client.get(ME, headers=user["headers"])).status_code == 200


async def test_logging_out_everywhere_leaves_other_users_logged_in(client, user, other_user):
    assert (await client.post(LOGOUT_ALL, headers=user["headers"])).status_code == 204

    assert (await client.get(ME, headers=other_user["headers"])).status_code == 200


async def test_a_token_that_was_logged_out_cannot_log_out_again(client, user):
    assert (await client.post(LOGOUT_ALL, headers=user["headers"])).status_code == 204

    assert (await client.post(LOGOUT_ALL, headers=user["headers"])).status_code == 401


# --- rate limit (#236) ---------------------------------------------------------

ATTEMPTS = 3


@pytest.fixture
def limits(monkeypatch):
    from app.core.config import settings

    monkeypatch.setattr(settings, "RATE_LIMIT_ENABLED", True)
    monkeypatch.setattr(settings, "RATE_LIMIT_PASSWORD_CHANGE_PER_USER", ATTEMPTS)
    monkeypatch.setattr(settings, "RATE_LIMIT_PASSWORD_CHANGE_WINDOW_MINUTES", 15)
    return settings


async def test_guessing_the_current_password_is_limited_per_user(client, user, limits):
    for _ in range(ATTEMPTS):
        assert (await _change(client, user["headers"], "wrong-guess")).status_code == 400

    r = await _change(client, user["headers"], "wrong-guess")

    assert r.status_code == 429
    assert r.json()["error"]["code"] == "too_many_requests"
    assert int(r.headers["Retry-After"]) > 0


async def test_once_limited_even_the_right_current_password_waits(client, user, limits):
    for _ in range(ATTEMPTS):
        await _change(client, user["headers"], "wrong-guess")

    r = await _change(client, user["headers"], user["password"])

    assert r.status_code == 429
    assert (await _login(client, user["email"], user["password"])).status_code == 200


async def test_the_limit_counts_from_every_device_of_the_user(client, user, limits):
    """One count per user, not per token: logging in again elsewhere does not
    buy more guesses."""
    for _ in range(ATTEMPTS):
        other_device = await _second_device(client, user)
        await _change(client, other_device, "wrong-guess")

    assert (await _change(client, user["headers"], "wrong-guess")).status_code == 429


async def test_a_successful_change_starts_the_count_again(client, user, limits):
    for _ in range(ATTEMPTS - 1):
        await _change(client, user["headers"], "wrong-guess")
    r = await _change(client, user["headers"], user["password"])
    assert r.status_code == 200
    headers = _bearer(r.json()["access_token"])

    for _ in range(ATTEMPTS):
        assert (await _change(client, headers, "wrong-guess")).status_code == 400


async def test_one_users_guesses_do_not_limit_another(client, user, other_user, limits):
    for _ in range(ATTEMPTS + 1):
        await _change(client, user["headers"], "wrong-guess")

    r = await _change(client, other_user["headers"], other_user["password"])

    assert r.status_code == 200, r.text


async def test_the_limit_from_another_address_counts_too(client, user, limits):
    """Counted per user, whatever address the requests come from."""
    transport = httpx.ASGITransport(app=app, client=("203.0.113.9", 50000))
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as elsewhere:
        for _ in range(ATTEMPTS):
            await _change(elsewhere, user["headers"], "wrong-guess")

    assert (await _change(client, user["headers"], user["password"])).status_code == 429


# --- what a stolen token could have set up goes too (#313) ---------------------
#
# Telegram linked with a stolen token answers the thief's chat; a Google
# account connected with one receives the user's schedule (the sync writes to
# the connected account). Ending every session takes both away.

TELEGRAM_ID = 4313


@pytest.fixture
def sessions(db_engine):
    from sqlalchemy.ext.asyncio import async_sessionmaker

    return async_sessionmaker(db_engine, expire_on_commit=False)


async def _link_token(sessions, user_id: int) -> str:
    from app.modules.telegram import service as telegram

    async with sessions() as s:
        token, _ = await telegram.create_link_token(s, user_id, token_version=0)
        await s.commit()
        return token


async def _use_link_token(sessions, token: str, telegram_user_id: int = TELEGRAM_ID):
    from app.modules.telegram import service as telegram

    async with sessions() as s:
        outcome = await telegram.link_account(
            s, token, telegram_user_id=telegram_user_id, chat_id=telegram_user_id, username=None
        )
        await s.commit()
        return outcome.result


async def _link_telegram(sessions, user_id: int, telegram_user_id: int = TELEGRAM_ID) -> None:
    from app.modules.telegram.service import LinkResult

    token = await _link_token(sessions, user_id)
    assert await _use_link_token(sessions, token, telegram_user_id) == LinkResult.LINKED


async def _linked_user(sessions, telegram_user_id: int = TELEGRAM_ID) -> int | None:
    from app.modules.telegram import service as telegram

    async with sessions() as s:
        return await telegram.linked_user_id(s, telegram_user_id)


async def _connect_google(client, user, fake) -> None:
    r = await client.post(f"{API}/integrations/google-calendar/authorize", headers=user["headers"])
    assert r.status_code == 200, r.text
    code, state = fake.consent(r.json()["url"])
    r = await client.post(
        f"{API}/integrations/google-calendar/callback",
        headers=user["headers"],
        json={"code": code, "state": state},
    )
    assert r.status_code == 200, r.text


async def _count(db_engine, table: str, user_id: int) -> int:
    async with db_engine.connect() as conn:
        return await conn.scalar(
            text(f"SELECT count(*) FROM {table} WHERE user_id = :id"), {"id": user_id}
        )


async def _upcoming_event(sessions, user_id: int) -> None:
    """An event the sync sends to Google once it is connected."""
    from datetime import UTC, datetime, timedelta

    from app.modules.schedule import service as schedule

    start = datetime.now(UTC) + timedelta(days=1)
    async with sessions() as s:
        await schedule.create_event(
            s, user_id, title="Dentist", start_time=start, end_time=start + timedelta(hours=1)
        )
        await s.commit()


async def _end_sessions(client, user, action: str) -> None:
    if action == "logout-all":
        r = await client.post(LOGOUT_ALL, headers=user["headers"])
        assert r.status_code == 204, r.text
    else:
        r = await _change(client, user["headers"], user["password"])
        assert r.status_code == 200, r.text


ACTIONS = pytest.mark.parametrize("action", ["logout-all", "change-password"])


@ACTIONS
async def test_ending_sessions_unlinks_telegram(client, user, sessions, action):
    await _link_telegram(sessions, user["id"])

    await _end_sessions(client, user, action)

    assert await _linked_user(sessions) is None
    password = NEW_PASSWORD if action == "change-password" else user["password"]
    login = await _login(client, user["email"], password)
    status = await client.get(f"{API}/telegram", headers=_bearer(login.json()["access_token"]))
    assert status.status_code == 200, status.text
    assert status.json()["linked"] is False


@ACTIONS
async def test_ending_sessions_voids_an_unfinished_link_token(
    client, user, sessions, db_engine, action
):
    from app.modules.telegram.service import LinkResult

    token = await _link_token(sessions, user["id"])

    await _end_sessions(client, user, action)

    assert await _use_link_token(sessions, token) == LinkResult.INVALID
    assert await _linked_user(sessions) is None
    assert await _count(db_engine, "telegram_link_tokens", user["id"]) == 0


async def test_the_bot_no_longer_answers_the_unlinked_chat(client, user, sessions):
    from app.modules.telegram import bot
    from tests.telegram_fake import feed, message_update

    await _link_telegram(sessions, user["id"])

    await _end_sessions(client, user, "logout-all")

    telegram = await feed(sessions, message_update("/today", user_id=TELEGRAM_ID))
    assert [m.text for m in telegram.sent()] == [bot.NOT_LINKED]


@ACTIONS
async def test_ending_sessions_disconnects_google_and_revokes(
    client, user, sessions, db_engine, fake, action
):
    await _upcoming_event(sessions, user["id"])
    await _connect_google(client, user, fake)
    assert await _count(db_engine, "calendar_sync_jobs", user["id"]) > 0

    await _end_sessions(client, user, action)

    assert await _count(db_engine, "integrations", user["id"]) == 0
    assert await _count(db_engine, "calendar_sync_jobs", user["id"]) == 0
    assert len(fake.refresh_tokens) == 1
    assert fake.revoked == set(fake.refresh_tokens)


@ACTIONS
async def test_ending_sessions_works_when_google_does_not_revoke(
    client, user, db_engine, fake, monkeypatch, caplog, action
):
    from app.modules.integrations import google

    await _connect_google(client, user, fake)
    # A path the fake does not serve: Google answers revoking with an error.
    monkeypatch.setattr(google, "REVOKE_URL", google.REVOKE_URL.replace("/revoke", "/missing"))

    await _end_sessions(client, user, action)

    assert await _count(db_engine, "integrations", user["id"]) == 0
    assert fake.revoked == set()
    assert "not revoked" in caplog.text


async def test_ending_sessions_leaves_other_users_connected(
    client, user, other_user, sessions, db_engine, fake
):
    await _link_telegram(sessions, other_user["id"], telegram_user_id=TELEGRAM_ID + 1)
    await _connect_google(client, other_user, fake)

    await _end_sessions(client, user, "logout-all")

    assert await _linked_user(sessions, TELEGRAM_ID + 1) == other_user["id"]
    assert await _count(db_engine, "integrations", other_user["id"]) == 1
    assert fake.revoked == set()


async def test_a_session_ended_meanwhile_disconnects_nothing(
    client, user, sessions, db_engine, fake, monkeypatch
):
    """Two requests end the sessions at once: the one whose token was ended
    by the other is refused and leaves Telegram and Google as they are (the
    other one, a real request, would have taken them away itself)."""
    from app.core import security
    from app.modules.auth import service

    await _link_telegram(sessions, user["id"])
    await _connect_google(client, user, fake)

    async def verify_while_another_change_lands(password_hash, password):
        async with db_engine.begin() as conn:
            await conn.execute(
                text("UPDATE users SET token_version = token_version + 1 WHERE id = :id"),
                {"id": user["id"]},
            )
        return await security.verify_password(password_hash, password)

    monkeypatch.setattr(service, "verify_password", verify_while_another_change_lands)

    r = await _change(client, user["headers"], user["password"])

    assert r.status_code == 401, r.text
    assert await _linked_user(sessions) == user["id"]
    assert await _count(db_engine, "integrations", user["id"]) == 1
    assert fake.revoked == set()


# --- a request already under way with the stolen token (#313 review) ----------
#
# get_current_user checks the token version when a request starts. A request
# that set up a link must not commit it after every session was ended: it
# holds the user's row (FOR SHARE) while it writes, so the logout either waits
# for it and then removes what it wrote, or goes first and the request is
# refused.


async def test_a_link_token_of_an_ended_session_is_refused(user, sessions, db_engine):
    from app.modules.telegram import service as telegram
    from app.modules.users.service import SessionEnded

    async with db_engine.begin() as conn:
        await conn.execute(
            text("UPDATE users SET token_version = token_version + 1 WHERE id = :id"),
            {"id": user["id"]},
        )

    async with sessions() as s:
        with pytest.raises(SessionEnded):
            await telegram.create_link_token(s, user["id"], token_version=0)
        await s.rollback()
    assert await _count(db_engine, "telegram_link_tokens", user["id"]) == 0


async def test_logging_out_waits_for_a_link_token_under_way_and_voids_it(user, sessions, db_engine):
    import asyncio

    from app.modules.auth import service as auth
    from app.modules.telegram import service as telegram
    from app.modules.users.models import User

    async with sessions() as thief:
        await telegram.create_link_token(thief, user["id"], token_version=0)

        async def log_out_everywhere():
            async with sessions() as s:
                victim = await s.get(User, user["id"])
                await auth.logout_everywhere(s, victim)
                await s.commit()

        logout = asyncio.create_task(log_out_everywhere())
        await asyncio.sleep(0.5)
        # The logout's version UPDATE waits for the link token's transaction.
        assert not logout.done()
        await thief.commit()
    await asyncio.wait_for(logout, 10)

    assert await _count(db_engine, "telegram_link_tokens", user["id"]) == 0


async def test_google_connected_while_every_session_ends_is_refused(
    client, user, db_engine, fake, monkeypatch
):
    """Connecting waits for Google with no transaction open (up to 10 s); a
    logout meanwhile must not be followed by the connection."""
    from app.modules.integrations import google

    exchange = google.exchange_code

    async def exchange_while_the_user_logs_out(code, verifier):
        grant = await exchange(code, verifier)
        async with db_engine.begin() as conn:
            await conn.execute(
                text("UPDATE users SET token_version = token_version + 1 WHERE id = :id"),
                {"id": user["id"]},
            )
        return grant

    monkeypatch.setattr(google, "exchange_code", exchange_while_the_user_logs_out)

    r = await client.post(f"{API}/integrations/google-calendar/authorize", headers=user["headers"])
    code, state = fake.consent(r.json()["url"])
    r = await client.post(
        f"{API}/integrations/google-calendar/callback",
        headers=user["headers"],
        json={"code": code, "state": state},
    )

    assert r.status_code == 401, r.text
    assert await _count(db_engine, "integrations", user["id"]) == 0
    # The access Google just granted is given up, not left behind.
    assert fake.revoked == set(fake.refresh_tokens)


# --- giving the Google access up never undoes the answer (#313 review) --------


def _give_up_fails(monkeypatch):
    """Anything going wrong after the commit, beyond what Google answers."""
    from app.modules.integrations import service as integrations

    async def broken(session, user_id, access):
        raise RuntimeError("something unexpected")

    monkeypatch.setattr(integrations, "give_up_google", broken)


async def test_a_failure_giving_google_up_still_returns_the_new_token(
    client, user, fake, monkeypatch, caplog
):
    await _connect_google(client, user, fake)
    _give_up_fails(monkeypatch)

    r = await _change(client, user["headers"], user["password"])

    assert r.status_code == 200, r.text
    me = await client.get(ME, headers=_bearer(r.json()["access_token"]))
    assert me.status_code == 200
    assert "not given up" in caplog.text


async def test_a_failure_giving_google_up_still_logs_out(client, user, fake, monkeypatch):
    await _connect_google(client, user, fake)
    _give_up_fails(monkeypatch)

    r = await client.post(LOGOUT_ALL, headers=user["headers"])

    assert r.status_code == 204, r.text


async def test_a_failure_giving_google_up_still_starts_the_count_again(
    client, user, fake, monkeypatch, limits
):
    await _connect_google(client, user, fake)
    for _ in range(ATTEMPTS - 1):
        assert (await _change(client, user["headers"], "wrong")).status_code == 400
    _give_up_fails(monkeypatch)

    r = await _change(client, user["headers"], user["password"])
    assert r.status_code == 200, r.text

    again = await _change(client, _bearer(r.json()["access_token"]), "wrong")
    assert again.status_code == 400, again.text


async def test_refused_new_passwords_with_the_right_current_one_do_not_use_up_the_limit(
    client, user, limits
):
    """A common new password (#207) is no guess at the current one, which was
    right: picking a few in a row must not lock the user out of changing it."""
    for _ in range(ATTEMPTS + 2):
        r = await _change(client, user["headers"], user["password"], "12345678")
        assert r.status_code == 422, r.text

    assert (await _change(client, user["headers"], user["password"])).status_code == 200


async def test_a_refused_new_password_starts_the_count_again(client, user, limits):
    """The right current password was given, as with a success."""
    for _ in range(ATTEMPTS - 1):
        await _change(client, user["headers"], "wrong-guess")
    await _change(client, user["headers"], user["password"], "12345678")

    for _ in range(ATTEMPTS):
        assert (await _change(client, user["headers"], "wrong-guess")).status_code == 400
