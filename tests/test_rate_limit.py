"""Rate limits on login, registration and connecting Google Calendar (#236).

Every test gets an empty fake Redis of its own (conftest.py), and limits are
off unless the test turns them on with the `limits` fixture below."""

import asyncio
import logging

import httpx
import pytest
import redis.exceptions

from app.core import rate_limit
from app.main import app

LOGIN = "/api/v1/auth/login"
REGISTER = "/api/v1/auth/register"
GOOGLE = "/api/v1/integrations/google-calendar"

FAILURES = 3  # failed logins allowed per email from one address in the tests
ACCOUNT_FAILURES = 6  # failed logins allowed per email from all addresses
WINDOW = 15  # minutes


@pytest.fixture
def limits(monkeypatch):
    from app.core.config import settings

    monkeypatch.setattr(settings, "RATE_LIMIT_ENABLED", True)
    monkeypatch.setattr(settings, "RATE_LIMIT_LOGIN_PER_EMAIL_AND_IP", FAILURES)
    monkeypatch.setattr(settings, "RATE_LIMIT_LOGIN_PER_EMAIL", ACCOUNT_FAILURES)
    monkeypatch.setattr(settings, "RATE_LIMIT_LOGIN_PER_IP", 100)
    monkeypatch.setattr(settings, "RATE_LIMIT_LOGIN_WINDOW_MINUTES", WINDOW)
    monkeypatch.setattr(settings, "RATE_LIMIT_LOGIN_KNOWN_DAYS", 30)
    monkeypatch.setattr(settings, "RATE_LIMIT_REGISTER_PER_IP", 2)
    monkeypatch.setattr(settings, "RATE_LIMIT_REGISTER_WINDOW_MINUTES", 60)
    monkeypatch.setattr(settings, "RATE_LIMIT_GOOGLE_PER_USER", 2)
    monkeypatch.setattr(settings, "RATE_LIMIT_GOOGLE_WINDOW_MINUTES", 60)
    monkeypatch.setattr(settings, "RATE_LIMIT_UPLOAD_PER_USER", 2)
    monkeypatch.setattr(settings, "RATE_LIMIT_UPLOAD_WINDOW_MINUTES", 60)
    return settings


def _from(ip: str) -> httpx.AsyncClient:
    """A client whose requests come from another address. Use it inside a
    test that has `client`, which points the app at the test database."""
    transport = httpx.ASGITransport(app=app, client=(ip, 50000))
    return httpx.AsyncClient(transport=transport, base_url="http://test")


async def _fail(client, email: str = "user@example.com"):
    return await client.post(LOGIN, json={"email": email, "password": "wrong-password"})


async def test_login_is_refused_with_429_after_n_failed_attempts(client, user, limits):
    for _ in range(FAILURES):
        assert (await _fail(client)).status_code == 401

    r = await _fail(client)

    assert r.status_code == 429
    assert r.json()["error"]["code"] == "too_many_requests"
    retry_after = int(r.headers["Retry-After"])
    assert 0 < retry_after <= WINDOW * 60
    assert r.json()["error"]["details"] == {"retry_after": retry_after}


async def test_the_right_password_waits_too_once_the_limit_is_reached(client, user, limits):
    """Otherwise the 429 would only slow the guessing down, not stop it."""
    for _ in range(FAILURES):
        await _fail(client)

    r = await client.post(LOGIN, json={"email": user["email"], "password": user["password"]})

    assert r.status_code == 429


async def test_an_unknown_email_is_limited_like_a_known_one(client, user, limits):
    """The 429 comes after as many attempts either way, so it does not tell
    whether the email is registered (#254)."""
    known = [(await _fail(client)).status_code for _ in range(FAILURES + 1)]
    unknown = [(await _fail(client, "nobody@example.com")).status_code for _ in range(FAILURES + 1)]

    assert known == unknown == [401] * FAILURES + [429]


async def test_the_limit_counts_an_email_in_any_case(client, user, limits):
    """bob@ and Bob@ are one account (#251), so one count."""
    for email in ("user@example.com", "USER@example.com", "User@Example.com"):
        assert (await _fail(client, email)).status_code == 401

    assert (await _fail(client, "uSeR@example.com")).status_code == 429


async def test_a_successful_login_starts_the_count_again(client, user, limits):
    for _ in range(FAILURES - 1):
        await _fail(client)
    ok = await client.post(LOGIN, json={"email": user["email"], "password": user["password"]})
    assert ok.status_code == 200

    for _ in range(FAILURES):
        assert (await _fail(client)).status_code == 401


async def test_the_limit_resets_when_its_window_ends(client, user, limits, rate_limit_redis):
    for _ in range(FAILURES):
        await _fail(client)
    assert (await _fail(client)).status_code == 429

    redis = rate_limit_redis
    keys = await redis.keys(f"{rate_limit.KEY_PREFIX}*")
    assert keys, "the count is kept in Redis"
    for key in keys:
        ttl = await redis.ttl(key)
        assert 0 < ttl <= WINDOW * 60, "every count expires with its window"
        await redis.pexpire(key, 1)  # the window ends now
    await asyncio.sleep(0.01)

    r = await client.post(LOGIN, json={"email": user["email"], "password": user["password"]})
    assert r.status_code == 200, r.text


async def test_one_users_failures_do_not_lock_another_user(client, user, other_user, limits):
    for _ in range(FAILURES + 2):
        await _fail(client)

    r = await client.post(
        LOGIN, json={"email": other_user["email"], "password": other_user["password"]}
    )

    assert r.status_code == 200


async def test_failures_from_another_address_do_not_lock_the_owner_out(client, user, limits):
    """Someone who knows the email and types wrong passwords from their own
    address is stopped there; the owner at theirs still logs in."""
    async with _from("203.0.113.7") as stranger:
        codes = [(await _fail(stranger)).status_code for _ in range(FAILURES + 2)]
    assert codes == [401] * FAILURES + [429] * 2

    r = await client.post(LOGIN, json={"email": user["email"], "password": user["password"]})

    assert r.status_code == 200, r.text


async def test_guessing_one_email_from_many_addresses_is_stopped(client, user, limits):
    """Spreading the guesses over addresses stays under the limit per
    address, so all addresses together have a higher limit of their own."""
    for i in range(ACCOUNT_FAILURES // 2):
        async with _from(f"203.0.113.{i + 1}") as guesser:
            for _ in range(2):
                assert (await _fail(guesser)).status_code == 401

    async with _from("198.51.100.1") as guesser:
        assert (await _fail(guesser)).status_code == 429


async def _guess_from_many_addresses(times: int = ACCOUNT_FAILURES - 1) -> None:
    """Wrong passwords for user@ from addresses of strangers, one from each,
    under the limit per address: together they fill the email's limit, with
    the owner's one login before them (every attempt counts there)."""
    for i in range(times):
        async with _from(f"203.0.113.{i + 1}") as guesser:
            assert (await _fail(guesser)).status_code == 401


async def _log_in(client, user) -> httpx.Response:
    return await client.post(LOGIN, json={"email": user["email"], "password": user["password"]})


async def test_strangers_guessing_from_many_addresses_do_not_lock_the_owner_out(
    client, user, limits
):
    """#328: the limit of all addresses is waived at an address the owner
    logged in from before, so ten addresses cannot keep them out."""
    assert (await _log_in(client, user)).status_code == 200

    await _guess_from_many_addresses()
    async with _from("198.51.100.1") as guesser:
        assert (await _fail(guesser)).status_code == 429  # strangers are still stopped

    r = await _log_in(client, user)
    assert r.status_code == 200, r.text


async def test_the_owners_login_does_not_reset_strangers_guesses(client, user, limits):
    """The waiver lets the owner in, so their login need not start the count
    of all addresses again: strangers' guesses keep counting to the end of
    the window, not just to the owner's next login (review of #328)."""
    assert (await _log_in(client, user)).status_code == 200
    await _guess_from_many_addresses(ACCOUNT_FAILURES - 3)
    assert (await _log_in(client, user)).status_code == 200  # counts one

    async with _from("198.51.100.1") as guesser:
        codes = [(await _fail(guesser)).status_code for _ in range(2)]

    assert codes == [401, 429]


async def test_at_a_new_address_the_owner_waits_with_everyone(client, user, limits):
    """Without the waiver the limit of all addresses would not stop anyone:
    an address the email never logged in from is held by it."""
    assert (await _log_in(client, user)).status_code == 200
    await _guess_from_many_addresses()

    async with _from("198.51.100.9") as new_address:
        r = await _log_in(new_address, user)

    assert r.status_code == 429


async def test_a_known_address_is_still_limited_per_email_there(client, user, limits):
    """Someone at the owner's address (an office, a shared network) still
    gets FAILURES guesses per window there, as before."""
    assert (await _log_in(client, user)).status_code == 200

    codes = [(await _fail(client)).status_code for _ in range(FAILURES + 1)]

    assert codes == [401] * FAILURES + [429]


async def test_the_waiver_is_for_that_email_only(client, user, other_user, limits):
    """An address user@ logged in from is no waiver for other@."""
    assert (await _log_in(client, user)).status_code == 200
    for i in range(ACCOUNT_FAILURES // 2):
        async with _from(f"203.0.113.{i + 1}") as guesser:
            for _ in range(2):
                assert (await _fail(guesser, other_user["email"])).status_code == 401

    r = await client.post(
        LOGIN, json={"email": other_user["email"], "password": other_user["password"]}
    )

    assert r.status_code == 429


async def test_a_failed_login_makes_no_address_known(client, user, limits):
    await _fail(client)
    await _guess_from_many_addresses(ACCOUNT_FAILURES - 2)
    async with _from("198.51.100.1") as guesser:
        assert (await _fail(guesser)).status_code == 401  # the email's last one

    assert (await _log_in(client, user)).status_code == 429


async def test_an_address_is_known_for_the_set_days_and_keeps_no_email(
    client, user, limits, rate_limit_redis
):
    limits.RATE_LIMIT_LOGIN_KNOWN_DAYS = 7
    assert (await _log_in(client, user)).status_code == 200

    keys = await rate_limit_redis.keys(f"{rate_limit.KEY_PREFIX}login-known-email-ip:*")
    assert len(keys) == 1
    assert b"example.com" not in keys[0]
    ttl = await rate_limit_redis.ttl(keys[0])
    assert 7 * 86400 - 60 < ttl <= 7 * 86400


async def test_a_known_address_is_forgotten_when_its_days_end(
    client, user, limits, rate_limit_redis
):
    assert (await _log_in(client, user)).status_code == 200
    [key] = await rate_limit_redis.keys(f"{rate_limit.KEY_PREFIX}login-known-email-ip:*")
    await rate_limit_redis.pexpire(key, 1)
    await asyncio.sleep(0.01)
    await _guess_from_many_addresses()

    assert (await _log_in(client, user)).status_code == 429


async def test_one_address_trying_many_emails_is_stopped(client, limits):
    """Guessing one password across many emails stays under the per-email
    limit, so attempts from one address are limited too."""
    limits.RATE_LIMIT_LOGIN_PER_IP = 4
    codes = [(await _fail(client, f"u{i}@example.com")).status_code for i in range(5)]

    assert codes == [401] * 4 + [429]

    async with _from("203.0.113.7") as elsewhere:
        assert (await _fail(elsewhere, "u0@example.com")).status_code == 401


async def test_registration_is_limited_per_address(client, limits):
    def body(i: int) -> dict:
        return {"email": f"new{i}@example.com", "password": "tram-violet-36"}

    assert (await client.post(REGISTER, json=body(1))).status_code == 201
    assert (await client.post(REGISTER, json=body(2))).status_code == 201

    r = await client.post(REGISTER, json=body(3))
    assert r.status_code == 429
    retry_after = int(r.headers["Retry-After"])
    assert 0 < retry_after <= 60 * 60
    assert r.json()["error"] == {
        "code": "too_many_requests",
        "message": "Too many attempts. Try again in 60 minutes.",
        "details": {"retry_after": retry_after},
    }

    async with _from("203.0.113.7") as elsewhere:
        assert (await elsewhere.post(REGISTER, json=body(3))).status_code == 201


async def test_connecting_google_calendar_is_limited_per_user(
    client, user, other_user, limits, google_configured
):
    for _ in range(2):
        r = await client.post(f"{GOOGLE}/authorize", headers=user["headers"])
        assert r.status_code == 200, r.text

    assert (await client.post(f"{GOOGLE}/authorize", headers=user["headers"])).status_code == 429

    r = await client.post(f"{GOOGLE}/authorize", headers=other_user["headers"])
    assert r.status_code == 200


async def test_file_uploads_are_limited_per_user(client, user, other_user, limits):
    """Counted before the body is read, whatever the upload's answer: each
    one holds up to 10 MB in the API's memory (#241)."""

    async def upload(headers):
        r = await client.post("/api/v1/tasks", json={"title": "t"}, headers=headers)
        task_id = r.json()["id"]
        return await client.post(
            f"/api/v1/tasks/{task_id}/attachments",
            params={"filename": "a.txt"},
            content=b"hello",
            headers={**headers, "Content-Type": "application/octet-stream"},
        )

    for _ in range(2):
        r = await upload(user["headers"])
        assert r.status_code == 201, r.text

    r = await upload(user["headers"])
    assert r.status_code == 429
    assert int(r.headers["Retry-After"]) > 0

    assert (await upload(other_user["headers"])).status_code == 201


async def test_the_google_callback_is_not_refused_by_the_limit(client, user, limits, fake):
    """The last authorize within the limit sends the user to Google; a 429
    on the way back would waste the consent they just gave (Google's code
    works once). The callback needs a state from authorize anyway."""
    url = None
    for _ in range(2):
        r = await client.post(f"{GOOGLE}/authorize", headers=user["headers"])
        assert r.status_code == 200, r.text
        url = r.json()["url"]

    code, state = fake.consent(url)
    r = await client.post(
        f"{GOOGLE}/callback", headers=user["headers"], json={"code": code, "state": state}
    )

    assert r.status_code == 200, r.text


async def test_redis_keeps_no_email_in_plain_text(client, user, limits, rate_limit_redis):
    await _fail(client)

    keys = [k.decode() for k in await rate_limit_redis.keys("*")]
    assert keys
    assert not any("example.com" in k for k in keys)


async def test_nothing_is_counted_when_limits_are_off(client, user, limits, rate_limit_redis):
    limits.RATE_LIMIT_ENABLED = False
    for _ in range(FAILURES + 2):
        assert (await _fail(client)).status_code == 401

    assert await rate_limit_redis.keys("*") == []


async def test_without_redis_login_still_works(client, user, limits, monkeypatch, caplog):
    """A Redis outage must not lock everyone out: the limit is skipped and
    the failure is logged without the connection error's text, which can
    carry the Redis password."""

    class Down:
        def pipeline(self, *args, **kwargs):
            raise redis.exceptions.ConnectionError("redis://:secret@redis:6379 refused")

        async def delete(self, *args):
            raise redis.exceptions.ConnectionError("redis://:secret@redis:6379 refused")

    monkeypatch.setattr(rate_limit, "redis_client", lambda: Down())

    with caplog.at_level(logging.WARNING, logger="app.core.rate_limit"):
        r = await client.post(LOGIN, json={"email": user["email"], "password": user["password"]})

    assert r.status_code == 200, r.text
    assert "ConnectionError" in caplog.text
    assert "secret" not in caplog.text


async def test_a_count_left_without_an_expiry_gets_one(limits, rate_limit_redis):
    """A key without a TTL (set by hand, restored from a dump) would refuse
    its identity for ever; the next hit gives it the window."""
    rule = rate_limit.Rule("test", 1, 60)
    await rate_limit_redis.set(rate_limit._key(rule, "someone"), 5)

    with pytest.raises(rate_limit.RateLimited) as refused:
        await rate_limit.hit((rule, "someone"))

    assert 0 < await rate_limit_redis.ttl(rate_limit._key(rule, "someone")) <= 60
    assert 0 < refused.value.details["retry_after"] <= 60


class _Pipeline:
    def __init__(self, error: Exception):
        self.error = error

    async def __aenter__(self):
        return self

    async def __aexit__(self, *exc):
        return False

    def __getattr__(self, name):
        return lambda *args, **kwargs: None

    async def execute(self):
        raise self.error


class _Failing:
    """A Redis client whose every command fails with `error` when sent."""

    def __init__(self, error: Exception):
        self.error = error

    def pipeline(self, *args, **kwargs):
        return _Pipeline(self.error)

    async def delete(self, *args):
        raise self.error


@pytest.mark.parametrize(
    "error",
    [
        redis.exceptions.TimeoutError("Timeout reading from redis:6379"),
        RuntimeError("Event loop is closed"),
    ],
    ids=["timeout", "any-error"],
)
async def test_any_redis_failure_lets_the_login_through(client, user, limits, monkeypatch, error):
    """Whatever goes wrong with the count, a timeout or a client bound to a
    closed event loop, login answers as if there were no limit: a 500 would
    lock everyone out."""
    monkeypatch.setattr(rate_limit, "redis_client", lambda: _Failing(error))

    r = await client.post(LOGIN, json={"email": user["email"], "password": user["password"]})

    assert r.status_code == 200, r.text


async def test_a_login_counts_all_its_limits_in_one_round_trip(
    client, user, limits, monkeypatch, rate_limit_redis
):
    """A slow Redis delays a login once, not once per limit."""
    pipelines = 0
    fake = rate_limit.redis_client()
    real_pipeline = fake.pipeline

    def counting_pipeline(*args, **kwargs):
        nonlocal pipelines
        pipelines += 1
        return real_pipeline(*args, **kwargs)

    monkeypatch.setattr(fake, "pipeline", counting_pipeline)
    monkeypatch.setattr(rate_limit, "redis_client", lambda: fake)

    assert (await _fail(client)).status_code == 401
    assert pipelines == 1


def test_each_event_loop_gets_a_client_of_its_own():
    """An asyncio Redis client works only in the loop it first connected
    in; a script or a worker task runs in another one."""

    async def current():
        return rate_limit._loop_client()

    first, second = asyncio.run(current()), asyncio.run(current())

    assert first is not second
