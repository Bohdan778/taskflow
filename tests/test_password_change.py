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
        {"current_password": "password123", "new_password": "short"},
        {"current_password": "password123", "new_password": "x" * 129},
        {"current_password": "password123"},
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
