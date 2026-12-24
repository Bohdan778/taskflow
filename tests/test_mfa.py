"""Two-step login (#210): setting up an authenticator app in Settings, the
second step of a login with its code or a backup code, the limits on wrong
codes, turning it off, and how it meets Google sign-in, passkeys and the
Telegram Mini App. Codes are made with RFC 6238 from the secret the API
gives, as an authenticator app makes them."""

import asyncio
from datetime import UTC, datetime, timedelta

import pytest
from sqlalchemy import func, select, update
from sqlalchemy.ext.asyncio import async_sessionmaker

from app.core import rate_limit
from app.core.config import settings
from app.modules.mail.messages import MailKind
from app.modules.mfa import service
from app.modules.mfa.models import BackupCode, TwoFactor, TwoFactorLogin
from app.modules.notifications.models import Notification
from app.modules.users.models import User
from tests.google_fake import KEY

API = "/api/v1"
PASSWORD = "tram-violet-36"
NEW_PASSWORD = "marble-heron-lantern-58"
WRONG = "000000"


@pytest.fixture
def sessions(db_engine):
    return async_sessionmaker(db_engine, expire_on_commit=False)


@pytest.fixture
def key(monkeypatch):
    """The secret is kept encrypted, so the server needs the key."""
    monkeypatch.setattr(settings, "CREDENTIALS_ENCRYPTION_KEY", KEY)


def _headers(token: str) -> dict:
    return {"Authorization": f"Bearer {token}"}


def _now_code(secret: str, steps: int = 0) -> str:
    return service.code_at(secret, service.step_at(datetime.now(UTC)) + steps)


def _other_code(code: str) -> str:
    """A code of six digits that is not this one."""
    return WRONG if code != WRONG else "111111"


async def _setup(client, headers, password=PASSWORD) -> dict:
    r = await client.post(f"{API}/auth/mfa/setup", headers=headers, json={"password": password})
    assert r.status_code == 200, r.text
    return r.json()


async def _enable(client, user) -> dict:
    """Two-step login on for the user: the secret and the backup codes."""
    secret = (await _setup(client, user["headers"]))["secret"]
    r = await client.post(
        f"{API}/auth/mfa/enable", headers=user["headers"], json={"code": _now_code(secret)}
    )
    assert r.status_code == 200, r.text
    return {"secret": secret, "codes": r.json()["backup_codes"]}


async def _login(client, email="user@example.com", password=PASSWORD):
    return await client.post(f"{API}/auth/login", json={"email": email, "password": password})


async def _pending(client, email="user@example.com") -> str:
    r = await _login(client, email)
    assert r.status_code == 200, r.text
    body = r.json()
    assert body["mfa_required"] is True and "access_token" not in body
    return body["mfa_token"]


async def _verify(client, token: str, code: str):
    return await client.post(f"{API}/auth/mfa/verify", json={"mfa_token": token, "code": code})


async def _me(client, token: str):
    return await client.get(f"{API}/users/me", headers=_headers(token))


async def _confirm_address(sessions, user_id: int) -> None:
    async with sessions() as s:
        await s.execute(update(User).where(User.id == user_id).values(email_verified_at=func.now()))
        await s.commit()


async def _mails(sessions, user_id: int) -> list[str]:
    async with sessions() as s:
        return list(
            await s.scalars(
                select(Notification.type)
                .where(Notification.user_id == user_id)
                .order_by(Notification.id)
            )
        )


# --- TOTP itself ---------------------------------------------------------------

# RFC 6238, appendix B: the SHA-1 secret "12345678901234567890", 8-digit codes
# of which an app shows the last 6.
RFC_SECRET = "GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ"


@pytest.mark.parametrize(
    ("seconds", "code"),
    [(59, "287082"), (1111111109, "081804"), (1234567890, "005924"), (2000000000, "279037")],
)
def test_codes_are_those_of_rfc_6238(seconds, code):
    assert service.code_at(RFC_SECRET, seconds // 30) == code


def test_a_code_works_one_step_either_side_of_now_and_no_further():
    now = datetime(2026, 12, 23, 12, 0, 15, tzinfo=UTC)
    current = service.step_at(now)
    for steps in (-1, 0, 1):
        code = service.code_at(RFC_SECRET, current + steps)
        assert service.matching_step(RFC_SECRET, code, now, None) == current + steps
    for steps in (-2, 2):
        code = service.code_at(RFC_SECRET, current + steps)
        assert service.matching_step(RFC_SECRET, code, now, None) is None


def test_the_edges_of_a_step_belong_to_it():
    start = datetime.fromtimestamp(30 * 59_000_000, UTC)
    step = service.step_at(start)
    assert service.step_at(start + timedelta(seconds=29.999)) == step
    assert service.step_at(start + timedelta(seconds=30)) == step + 1
    # 59 s after the start of a step, its code is two steps old: refused.
    code = service.code_at(RFC_SECRET, step)
    assert service.matching_step(RFC_SECRET, code, start + timedelta(seconds=59), None) == step
    assert service.matching_step(RFC_SECRET, code, start + timedelta(seconds=60), None) is None


def test_no_code_of_the_last_accepted_step_or_before_works():
    now = datetime(2026, 12, 23, 12, 0, 15, tzinfo=UTC)
    current = service.step_at(now)
    code = service.code_at(RFC_SECRET, current)
    assert service.matching_step(RFC_SECRET, code, now, current) is None
    assert service.matching_step(RFC_SECRET, code, now, current - 1) == current
    later = service.code_at(RFC_SECRET, current + 1)
    assert service.matching_step(RFC_SECRET, later, now, current) == current + 1


def test_only_six_digits_are_a_code():
    now = datetime(2026, 12, 23, 12, 0, 15, tzinfo=UTC)
    code = service.code_at(RFC_SECRET, service.step_at(now))
    for typed in (code[:5], code + "0", f"+{code[1:]}", f" {code}", "٠" * 6):
        assert service.matching_step(RFC_SECRET, typed, now, None) is None


def test_the_qr_address_names_taskflow_and_the_account():
    uri = service.otpauth_uri("ABCDEF", "ann+work@example.com")
    assert uri == (
        "otpauth://totp/TaskFlow:ann%2Bwork@example.com"
        "?secret=ABCDEF&issuer=TaskFlow&algorithm=SHA1&digits=6&period=30"
    )


def test_new_secrets_are_random_160_bits():
    secrets = {service.new_secret() for _ in range(20)}
    assert len(secrets) == 20
    assert all(len(s) == 32 for s in secrets)


# --- setting it up ---------------------------------------------------------------


async def test_it_is_off_until_turned_on(client, user, key):
    r = await client.get(f"{API}/auth/mfa", headers=user["headers"])
    assert r.json() == {
        "available": True,
        "enabled": False,
        "enabled_at": None,
        "backup_codes_left": 0,
        "reminder": True,
    }


async def test_without_the_key_it_cannot_be_set_up(client, user):
    assert (await client.get(f"{API}/auth/mfa", headers=user["headers"])).json()["available"] is (
        False
    )
    r = await client.post(
        f"{API}/auth/mfa/setup", headers=user["headers"], json={"password": PASSWORD}
    )
    assert r.status_code == 503
    assert r.json()["error"]["code"] == "mfa_unavailable"


async def test_setting_up_takes_the_password(client, user, key):
    """A stolen token alone must not put the thief's app on the account."""
    r = await client.post(
        f"{API}/auth/mfa/setup", headers=user["headers"], json={"password": "wrong-password"}
    )
    assert r.status_code == 400
    assert r.json()["error"]["code"] == "wrong_password"


async def test_a_google_only_user_sets_a_password_first(client, user, key, sessions):
    async with sessions() as s:
        await s.execute(update(User).where(User.id == user["id"]).values(password_hash=None))
        await s.commit()
    r = await client.post(
        f"{API}/auth/mfa/setup", headers=user["headers"], json={"password": PASSWORD}
    )
    assert r.status_code == 409
    assert r.json()["error"]["code"] == "no_password"


async def test_a_setup_changes_nothing_at_login_until_a_code_confirms_it(client, user, key):
    started = await _setup(client, user["headers"])
    assert started["otpauth_uri"].startswith("otpauth://totp/TaskFlow:user@example.com?secret=")
    assert f"secret={started['secret']}" in started["otpauth_uri"]

    r = await _login(client)
    assert "access_token" in r.json()


async def test_a_wrong_code_does_not_turn_it_on(client, user, key):
    secret = (await _setup(client, user["headers"]))["secret"]
    r = await client.post(
        f"{API}/auth/mfa/enable",
        headers=user["headers"],
        json={"code": _other_code(_now_code(secret))},
    )
    assert r.status_code == 400
    assert r.json()["error"]["code"] == "wrong_code"
    assert (await client.get(f"{API}/auth/mfa", headers=user["headers"])).json()["enabled"] is (
        False
    )


async def test_a_code_turns_it_on_with_ten_backup_codes(client, user, key, sessions, mail_server):
    await _confirm_address(sessions, user["id"])
    enabled = await _enable(client, user)

    assert len(enabled["codes"]) == 10 and len(set(enabled["codes"])) == 10
    assert all(len(c) == 11 and c[5] == "-" for c in enabled["codes"])
    state = (await client.get(f"{API}/auth/mfa", headers=user["headers"])).json()
    assert state["enabled"] is True and state["backup_codes_left"] == 10
    assert MailKind.TWO_FACTOR_ENABLED in await _mails(sessions, user["id"])


async def test_neither_the_secret_nor_the_backup_codes_are_stored_as_they_are(
    client, user, key, sessions
):
    enabled = await _enable(client, user)
    async with sessions() as s:
        row = await s.get(TwoFactor, user["id"])
        hashes = list(await s.scalars(select(BackupCode.code_hash)))
    assert row is not None and enabled["secret"] not in row.secret
    stored = " ".join(hashes)
    assert not any(c.replace("-", "") in stored or c in stored for c in enabled["codes"])


async def test_an_old_setup_must_be_started_again(client, user, key, sessions):
    secret = (await _setup(client, user["headers"]))["secret"]
    async with sessions() as s:
        await s.execute(update(TwoFactor).values(created_at=func.now() - service.SETUP_LIFETIME))
        await s.commit()
    r = await client.post(
        f"{API}/auth/mfa/enable", headers=user["headers"], json={"code": _now_code(secret)}
    )
    assert r.status_code == 400
    assert r.json()["error"]["code"] == "mfa_setup_expired"


async def test_a_setup_from_before_every_session_ended_is_not_turned_on(
    client, user, key, sessions
):
    secret = (await _setup(client, user["headers"]))["secret"]
    r = await client.post(f"{API}/auth/logout-all", headers=user["headers"])
    assert r.status_code == 204
    token = (await _login(client)).json()["access_token"]

    r = await client.post(
        f"{API}/auth/mfa/enable", headers=_headers(token), json={"code": _now_code(secret)}
    )
    assert r.status_code == 400
    assert r.json()["error"]["code"] == "mfa_setup_expired"


async def test_a_new_setup_replaces_the_one_under_way(client, user, key):
    first = (await _setup(client, user["headers"]))["secret"]
    second = (await _setup(client, user["headers"]))["secret"]
    assert first != second
    r = await client.post(
        f"{API}/auth/mfa/enable", headers=user["headers"], json={"code": _now_code(first)}
    )
    assert r.json()["error"]["code"] == "wrong_code"


async def test_once_on_no_other_app_is_set_up_over_it(client, user, key):
    await _enable(client, user)
    r = await client.post(
        f"{API}/auth/mfa/setup", headers=user["headers"], json={"password": PASSWORD}
    )
    assert r.status_code == 409
    assert r.json()["error"]["code"] == "mfa_enabled"


# --- logging in ------------------------------------------------------------------


async def test_the_password_alone_gives_no_access_token(client, user, key):
    await _enable(client, user)
    r = await _login(client)
    body = r.json()
    assert r.status_code == 200
    assert set(body) == {"mfa_required", "mfa_token", "expires_in", "telegram"}
    assert body["telegram"] is False  # none linked (#391)
    assert body["expires_in"] == 300
    # The pending login's token is no access token.
    assert (await _me(client, body["mfa_token"])).status_code == 401


async def test_a_wrong_password_is_still_a_401(client, user, key):
    await _enable(client, user)
    assert (await _login(client, password="wrong-password")).status_code == 401


async def test_a_code_of_the_app_finishes_the_login(client, user, key):
    enabled = await _enable(client, user)
    r = await _verify(client, await _pending(client), _now_code(enabled["secret"], 1))
    assert r.status_code == 200, r.text
    assert (await _me(client, r.json()["access_token"])).json()["id"] == user["id"]


async def test_a_code_works_once(client, user, key):
    """The code that turned it on, and one used to log in, work no more."""
    enabled = await _enable(client, user)
    used = _now_code(enabled["secret"])
    r = await _verify(client, await _pending(client), used)
    assert r.json()["error"]["code"] == "wrong_code"

    later = _now_code(enabled["secret"], 1)
    assert (await _verify(client, await _pending(client), later)).status_code == 200
    r = await _verify(client, await _pending(client), later)
    assert r.status_code == 400


async def test_a_pending_login_finishes_once(client, user, key):
    enabled = await _enable(client, user)
    token = await _pending(client)
    assert (await _verify(client, token, _now_code(enabled["secret"], 1))).status_code == 200
    r = await _verify(client, token, enabled["codes"][0])
    assert r.json()["error"]["code"] == "mfa_login_expired"


async def test_a_backup_code_finishes_a_login_once(client, user, key, sessions, mail_server):
    await _confirm_address(sessions, user["id"])
    enabled = await _enable(client, user)
    code = enabled["codes"][3]

    # As typed from paper: upper case, spaces, no dash.
    typed = f" {code.upper().replace('-', ' ')} "
    assert (await _verify(client, await _pending(client), typed)).status_code == 200
    r = await _verify(client, await _pending(client), code)
    assert r.json()["error"]["code"] == "wrong_code"

    state = (await client.get(f"{API}/auth/mfa", headers=user["headers"])).json()
    assert state["backup_codes_left"] == 9
    assert MailKind.BACKUP_CODE_USED in await _mails(sessions, user["id"])


async def test_another_users_backup_code_does_not_work(client, user, other_user, key):
    await _enable(client, user)
    others = await _enable(client, other_user)
    r = await _verify(client, await _pending(client), others["codes"][0])
    assert r.json()["error"]["code"] == "wrong_code"


async def test_a_pending_login_takes_five_wrong_codes(client, user, key):
    enabled = await _enable(client, user)
    token = await _pending(client)
    wrong = _other_code(_now_code(enabled["secret"], 1))
    for left in (4, 3, 2, 1, 0):
        r = await _verify(client, token, wrong)
        assert r.json()["error"]["code"] == "wrong_code"
        assert r.json()["error"]["details"] == {"attempts_left": left}
    r = await _verify(client, token, _now_code(enabled["secret"], 1))
    assert r.json()["error"]["code"] == "mfa_login_expired"


async def test_wrong_codes_over_many_pending_logins_stop_the_user_for_a_while(
    client, user, key, sessions
):
    """Whoever knows the password could start a login per guess: the
    user's count holds over all of them, in the database."""
    enabled = await _enable(client, user)
    wrong = "abcde-fghjk"  # no backup code anyone was given
    for _ in range(service.FAILURES_MAX // 2):
        token = await _pending(client)
        for _ in range(2):
            assert (await _verify(client, token, wrong)).status_code == 400

    r = await _verify(client, await _pending(client), _now_code(enabled["secret"], 1))
    assert r.status_code == 429
    assert 0 < int(r.headers["Retry-After"]) <= 15 * 60

    async with sessions() as s:
        await s.execute(
            update(TwoFactor).values(failures_since=func.now() - service.FAILURES_WINDOW)
        )
        await s.commit()
    r = await _verify(client, await _pending(client), _now_code(enabled["secret"], 1))
    assert r.status_code == 200, r.text


async def test_the_owners_login_does_not_start_the_users_count_again(client, user, key, sessions):
    """Else each login of the owner would give whoever guesses with the
    password a fresh FAILURES_MAX."""
    enabled = await _enable(client, user)
    token = await _pending(client)
    assert (await _verify(client, token, WRONG + "x")).status_code == 400
    assert (await _verify(client, token, _now_code(enabled["secret"], 1))).status_code == 200
    async with sessions() as s:
        row = await s.get(TwoFactor, user["id"])
    assert row is not None and row.failures == 1 and row.failures_since is not None


async def test_a_pending_login_expires(client, user, key, sessions):
    enabled = await _enable(client, user)
    token = await _pending(client)
    async with sessions() as s:
        await s.execute(update(TwoFactorLogin).values(expires_at=func.now()))
        await s.commit()
    r = await _verify(client, token, _now_code(enabled["secret"], 1))
    assert r.json()["error"]["code"] == "mfa_login_expired"


async def test_expired_pending_logins_are_deleted_on_the_way(client, user, key, sessions):
    await _enable(client, user)
    await _pending(client)
    async with sessions() as s:
        await s.execute(update(TwoFactorLogin).values(expires_at=func.now() - timedelta(1)))
        await s.commit()
    await _pending(client)
    async with sessions() as s:
        assert await s.scalar(select(func.count()).select_from(TwoFactorLogin)) == 1


async def test_a_made_up_pending_login_is_refused(client, user, key):
    await _enable(client, user)
    r = await _verify(client, "made-up", "123456")
    assert r.status_code == 400
    assert r.json()["error"]["code"] == "mfa_login_expired"


async def test_a_pending_login_ends_when_the_password_is_changed(client, user, key):
    enabled = await _enable(client, user)
    token = await _pending(client)
    r = await client.post(
        f"{API}/auth/change-password",
        headers=user["headers"],
        json={"current_password": PASSWORD, "new_password": NEW_PASSWORD},
    )
    assert r.status_code == 200
    r = await _verify(client, token, _now_code(enabled["secret"], 1))
    assert r.json()["error"]["code"] == "mfa_login_expired"


async def test_ending_every_session_keeps_two_step_login(client, user, key):
    await _enable(client, user)
    assert (await client.post(f"{API}/auth/logout-all", headers=user["headers"])).status_code == 204
    assert "mfa_token" in (await _login(client)).json()


async def test_the_login_counts_as_a_success_only_after_the_code(
    client, user, key, rate_limit_redis, monkeypatch
):
    """The address is remembered as the owner's (#328) only once the code
    is right: a thief with the password alone does not get it."""
    monkeypatch.setattr(settings, "RATE_LIMIT_ENABLED", True)
    enabled = await _enable(client, user)
    pair = "user@example.com 127.0.0.1"
    known = rate_limit._key(rate_limit.login_known_pair(), pair)
    await rate_limit_redis.delete(known)

    token = await _pending(client)
    assert not await rate_limit_redis.exists(known)
    assert (await _verify(client, token, _now_code(enabled["secret"], 1))).status_code == 200
    assert await rate_limit_redis.exists(known)


async def test_a_missing_or_changed_key_is_no_wrong_code(client, user, key, sessions, monkeypatch):
    """The server's fault: the user is told so, nothing is counted against
    them, and a backup code or the password still works."""
    from cryptography.fernet import Fernet

    enabled = await _enable(client, user)
    monkeypatch.setattr(settings, "CREDENTIALS_ENCRYPTION_KEY", Fernet.generate_key().decode())
    token = await _pending(client)
    for _ in range(service.ATTEMPTS_MAX + 1):
        r = await _verify(client, token, _now_code(enabled["secret"], 1))
        assert r.status_code == 503
        assert r.json()["error"]["code"] == "mfa_unavailable"
    async with sessions() as s:
        row = await s.get(TwoFactor, user["id"])
        pending = await s.scalar(select(TwoFactorLogin))
    assert row is not None and row.failures == 0
    assert pending is not None and pending.attempts == 0
    assert (await _verify(client, token, enabled["codes"][0])).status_code == 200

    r = await client.post(
        f"{API}/auth/mfa/disable",
        headers=user["headers"],
        json={"code": _now_code(enabled["secret"], 1)},
    )
    assert r.json()["error"]["code"] == "mfa_unavailable"
    r = await client.post(
        f"{API}/auth/mfa/disable", headers=user["headers"], json={"password": PASSWORD}
    )
    assert r.status_code == 204


# --- backup codes and turning it off ----------------------------------------------


async def test_new_backup_codes_replace_the_old(client, user, key):
    enabled = await _enable(client, user)
    r = await client.post(
        f"{API}/auth/mfa/backup-codes", headers=user["headers"], json={"password": PASSWORD}
    )
    assert r.status_code == 200
    new = r.json()["backup_codes"]
    assert len(new) == 10 and not set(new) & set(enabled["codes"])
    assert (await _verify(client, await _pending(client), enabled["codes"][0])).status_code == 400
    assert (await _verify(client, await _pending(client), new[0])).status_code == 200


@pytest.mark.parametrize("path", ["backup-codes", "disable"])
async def test_confirming_takes_the_password_or_a_code(client, user, key, path):
    enabled = await _enable(client, user)
    url = f"{API}/auth/mfa/{path}"
    for body in ({}, {"password": PASSWORD, "code": enabled["codes"][0]}):
        assert (await client.post(url, headers=user["headers"], json=body)).status_code == 422
    r = await client.post(url, headers=user["headers"], json={"password": "wrong-password"})
    assert r.json()["error"]["code"] == "wrong_password"
    r = await client.post(url, headers=user["headers"], json={"code": WRONG + "x"})
    assert r.json()["error"]["code"] == "wrong_code"
    r = await client.post(
        url, headers=user["headers"], json={"code": _now_code(enabled["secret"], 1)}
    )
    assert r.status_code in (200, 204), r.text


async def test_turning_it_off_lets_the_password_log_in_alone(
    client, user, key, sessions, mail_server
):
    await _confirm_address(sessions, user["id"])
    await _enable(client, user)
    pending = await _pending(client)
    r = await client.post(
        f"{API}/auth/mfa/disable", headers=user["headers"], json={"password": PASSWORD}
    )
    assert r.status_code == 204

    assert "access_token" in (await _login(client)).json()
    assert (await _verify(client, pending, "123456")).json()["error"]["code"] == (
        "mfa_login_expired"
    )
    assert MailKind.TWO_FACTOR_DISABLED in await _mails(sessions, user["id"])
    async with sessions() as s:
        assert await s.scalar(select(func.count()).select_from(BackupCode)) == 0
        assert await s.get(TwoFactor, user["id"]) is None


async def test_a_lost_phone_turns_it_off_with_a_backup_code(client, user, key):
    enabled = await _enable(client, user)
    r = await client.post(
        f"{API}/auth/mfa/disable", headers=user["headers"], json={"code": enabled["codes"][9]}
    )
    assert r.status_code == 204


async def test_what_is_off_cannot_be_turned_off(client, user, key):
    r = await client.post(
        f"{API}/auth/mfa/disable", headers=user["headers"], json={"password": PASSWORD}
    )
    assert r.status_code == 409
    assert r.json()["error"]["code"] == "mfa_not_enabled"


async def test_wrong_codes_in_settings_count_in_the_database_too(client, user, key):
    """With Redis down a token holder must still not guess codes without end."""
    enabled = await _enable(client, user)
    url = f"{API}/auth/mfa/backup-codes"
    for _ in range(service.FAILURES_MAX):
        r = await client.post(url, headers=user["headers"], json={"code": WRONG + "x"})
        assert r.json()["error"]["code"] == "wrong_code"
    r = await client.post(
        url, headers=user["headers"], json={"code": _now_code(enabled["secret"], 1)}
    )
    assert r.status_code == 429
    # And the login's count is the same one.
    r = await _verify(client, await _pending(client), _now_code(enabled["secret"], 1))
    assert r.status_code == 429


async def test_codes_in_settings_are_limited_per_user(client, user, key, monkeypatch):
    enabled = await _enable(client, user)
    monkeypatch.setattr(settings, "RATE_LIMIT_ENABLED", True)
    monkeypatch.setattr(settings, "RATE_LIMIT_MFA_CODE_PER_USER", 2)
    url = f"{API}/auth/mfa/disable"
    for _ in range(2):
        r = await client.post(url, headers=user["headers"], json={"code": WRONG + "x"})
        assert r.status_code == 400
    r = await client.post(
        url, headers=user["headers"], json={"code": _now_code(enabled["secret"], 1)}
    )
    assert r.status_code == 429


# --- other ways in -----------------------------------------------------------------


async def test_the_telegram_mini_app_asks_for_the_code_too(
    client, user, key, db_engine, monkeypatch
):
    from tests.test_telegram_login import BOT_TOKEN, _link, fields, sign

    monkeypatch.setattr(settings, "TELEGRAM_BOT_TOKEN", BOT_TOKEN)
    monkeypatch.setattr(settings, "TELEGRAM_BOT_USERNAME", "taskflow_test_bot")
    await _link(db_engine, user["id"])
    enabled = await _enable(client, user)

    r = await client.post(
        f"{API}/auth/telegram",
        json={"init_data": sign(BOT_TOKEN, fields(at=datetime.now(UTC)))},
    )
    assert r.status_code == 200, r.text
    assert "access_token" not in r.json()
    r = await _verify(client, r.json()["mfa_token"], _now_code(enabled["secret"], 1))
    assert (await _me(client, r.json()["access_token"])).json()["id"] == user["id"]


async def test_a_passkey_signs_in_without_the_code(client, user, key):
    """A passkey stands for two factors already (#211)."""
    from tests.test_passkeys import _add
    from tests.test_passkeys import _login as passkey_login

    authenticator = await _add(client, user["headers"])
    await _enable(client, user)
    r = await passkey_login(client, authenticator)
    assert r.status_code == 200, r.text
    assert "access_token" in r.json()


async def test_google_does_not_link_by_email_to_an_account_with_two_step_login(
    client, fake, sessions
):
    """Google sign-in skips the code: linking by the address alone would
    let in whoever holds the Google account, past the user's app."""
    from tests.test_google_login import _link, _password_user, _sign_in

    owner = await _password_user(client, email="ann@gmail.com")
    await _confirm_address(sessions, owner["id"])
    owner["email"] = "ann@gmail.com"
    await _enable(client, owner)

    r = await _sign_in(client, fake)
    assert r.status_code == 409
    assert r.json()["error"]["code"] == "google_link_from_settings"
    # Added from Settings by the user, with the password (#395), Google then
    # signs in without the code.
    r = await _link(client, fake, owner, start={"password": PASSWORD})
    assert r.status_code == 200, r.text
    r = await _sign_in(client, fake)
    assert "access_token" in r.json()


# --- adding a way in that skips the code (#395) -----------------------------------

PASSKEY_START = f"{API}/auth/passkeys/register/options"
GOOGLE_START = f"{API}/auth/google/link/authorize"
STARTS = pytest.mark.parametrize("url", [PASSKEY_START, GOOGLE_START], ids=["passkey", "google"])


@STARTS
async def test_with_it_on_a_token_alone_adds_no_way_in(client, user, key, google_configured, url):
    """A stolen token must not add the thief's passkey or Google account:
    those sign in without the code."""
    await _enable(client, user)
    for body in (None, {}):
        r = await client.post(url, headers=user["headers"], json=body)
        assert r.status_code == 403, r.text
        assert r.json()["error"]["code"] == "mfa_confirmation_required"


@STARTS
async def test_with_it_on_the_password_or_a_code_adds_one(
    client, user, key, google_configured, url
):
    enabled = await _enable(client, user)
    for body in (
        {"password": PASSWORD},
        {"code": _now_code(enabled["secret"], 1)},
        {"code": enabled["codes"][0]},
    ):
        r = await client.post(url, headers=user["headers"], json=body)
        assert r.status_code == 200, (body, r.text)


@STARTS
async def test_a_wrong_password_or_code_adds_none(client, user, key, google_configured, url):
    enabled = await _enable(client, user)
    r = await client.post(url, headers=user["headers"], json={"password": "wrong-password"})
    assert (r.status_code, r.json()["error"]["code"]) == (400, "wrong_password")
    r = await client.post(url, headers=user["headers"], json={"code": WRONG + "x"})
    assert (r.status_code, r.json()["error"]["code"]) == (400, "wrong_code")
    both = {"password": PASSWORD, "code": enabled["codes"][0]}
    assert (await client.post(url, headers=user["headers"], json=both)).status_code == 422


@STARTS
async def test_a_backup_code_that_confirms_is_used_up(client, user, key, google_configured, url):
    enabled = await _enable(client, user)
    body = {"code": enabled["codes"][3]}
    assert (await client.post(url, headers=user["headers"], json=body)).status_code == 200
    r = await client.post(url, headers=user["headers"], json=body)
    assert r.json()["error"]["code"] == "wrong_code"
    assert (await _verify(client, await _pending(client), enabled["codes"][3])).status_code == 400


@STARTS
async def test_wrong_codes_here_count_with_those_of_the_login(
    client, user, key, google_configured, url
):
    enabled = await _enable(client, user)
    for _ in range(service.FAILURES_MAX):
        r = await client.post(url, headers=user["headers"], json={"code": WRONG + "x"})
        assert r.json()["error"]["code"] == "wrong_code"
    good = {"code": _now_code(enabled["secret"], 1)}
    assert (await client.post(url, headers=user["headers"], json=good)).status_code == 429
    r = await _verify(client, await _pending(client), _now_code(enabled["secret"], 1))
    assert r.status_code == 429


@STARTS
async def test_codes_here_are_limited_per_user(
    client, user, key, google_configured, url, monkeypatch
):
    enabled = await _enable(client, user)
    monkeypatch.setattr(settings, "RATE_LIMIT_ENABLED", True)
    monkeypatch.setattr(settings, "RATE_LIMIT_MFA_CODE_PER_USER", 2)
    for _ in range(2):
        r = await client.post(url, headers=user["headers"], json={"code": WRONG + "x"})
        assert r.status_code == 400
    good = {"code": _now_code(enabled["secret"], 1)}
    assert (await client.post(url, headers=user["headers"], json=good)).status_code == 429


@STARTS
async def test_with_it_off_nothing_more_is_asked(client, user, key, google_configured, url):
    assert (await client.post(url, headers=user["headers"])).status_code == 200
    # A password sent anyway is not checked: nothing is turned on to confirm.
    r = await client.post(url, headers=user["headers"], json={"password": "wrong-password"})
    assert r.status_code == 200, r.text


@STARTS
async def test_with_it_off_a_password_sent_anyway_leaves_the_password_limit(
    client, user, google_configured, url, monkeypatch
):
    """Nothing is checked then, so nothing may count or start the count of
    password guesses again: else a token holder clears it between guesses."""
    monkeypatch.setattr(settings, "RATE_LIMIT_ENABLED", True)
    monkeypatch.setattr(settings, "RATE_LIMIT_PASSWORD_CHANGE_PER_USER", 2)
    change = f"{API}/auth/change-password"
    guess = {"current_password": "wrong-guess", "new_password": NEW_PASSWORD}
    for _ in range(2):
        assert (await client.post(change, headers=user["headers"], json=guess)).status_code == 400
    r = await client.post(url, headers=user["headers"], json={"password": "wrong-guess"})
    assert r.status_code == 200, r.text
    assert (await client.post(change, headers=user["headers"], json=guess)).status_code == 429


async def test_a_passkey_confirmed_with_the_password_signs_in_without_the_code(client, user, key):
    from tests.passkey_fake import Authenticator
    from tests.test_passkeys import _finish_adding
    from tests.test_passkeys import _login as passkey_login

    await _enable(client, user)
    r = await client.post(PASSKEY_START, headers=user["headers"], json={"password": PASSWORD})
    started = r.json()
    authenticator = Authenticator()
    r = await _finish_adding(
        client, user["headers"], started, authenticator.create(started["options"])
    )
    assert r.status_code == 201, r.text
    assert "access_token" in (await passkey_login(client, authenticator)).json()


# --- at the same moment --------------------------------------------------------------


async def test_one_code_sent_twice_at_once_logs_in_once(client, user, key):
    """Two pending logins, the same code at the same moment: the user's row
    lock lets one through, and the other finds the code used."""
    enabled = await _enable(client, user)
    tokens = [await _pending(client) for _ in range(2)]
    code = _now_code(enabled["secret"], 1)
    results = await asyncio.gather(*(_verify(client, t, code) for t in tokens))
    assert sorted(r.status_code for r in results) == [200, 400], [r.text for r in results]
    assert [r.json()["error"]["code"] for r in results if r.status_code == 400] == ["wrong_code"]


async def test_one_pending_login_finishes_once_at_once(client, user, key):
    enabled = await _enable(client, user)
    token = await _pending(client)
    results = await asyncio.gather(*(_verify(client, token, c) for c in enabled["codes"][:2]))
    assert sorted(r.status_code for r in results) == [200, 400], [r.text for r in results]
    assert [r.json()["error"]["code"] for r in results if r.status_code == 400] == [
        "mfa_login_expired"
    ]


async def test_turning_it_off_while_a_login_finishes_breaks_nothing(client, user, key):
    enabled = await _enable(client, user)
    token = await _pending(client)
    verify, disable = await asyncio.gather(
        _verify(client, token, enabled["codes"][0]),
        client.post(
            f"{API}/auth/mfa/disable", headers=user["headers"], json={"password": PASSWORD}
        ),
    )
    assert disable.status_code == 204, disable.text
    assert verify.status_code in (200, 400), verify.text
