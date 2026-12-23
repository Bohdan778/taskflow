"""Signing in from the Telegram Mini App with its initData (#204).

The initData here is signed by sign(), written from Telegram's rules
(https://core.telegram.org/bots/webapps#validating-data-received-via-the-mini-app)
with hmac directly, not with the library the API checks it with."""

import hashlib
import hmac
import json
from datetime import UTC, datetime, timedelta
from urllib.parse import urlencode

import pytest

from app.modules.telegram.service import InvalidInitData, checked_telegram_user_id

BOT_TOKEN = "42:test-token"
NOW = datetime(2026, 12, 22, 12, 0, tzinfo=UTC)


def sign(bot_token: str, fields: dict[str, str]) -> str:
    """initData as Telegram sends it: the fields and their hash, url-encoded."""
    check_string = "\n".join(f"{key}={fields[key]}" for key in sorted(fields))
    secret = hmac.new(b"WebAppData", bot_token.encode(), hashlib.sha256).digest()
    digest = hmac.new(secret, check_string.encode(), hashlib.sha256).hexdigest()
    return urlencode({**fields, "hash": digest})


def fields(*, user_id: int = 777, at: datetime = NOW, user: str | None = None) -> dict[str, str]:
    return {
        "auth_date": str(int(at.timestamp())),
        "query_id": "AAHdF6IQAAAAAN0XohDhrOrc",
        "user": user if user is not None else json.dumps({"id": user_id, "first_name": "Ann"}),
    }


def check(init_data: str) -> int:
    return checked_telegram_user_id(
        init_data, bot_token=BOT_TOKEN, now=NOW, max_age=timedelta(minutes=60)
    )


def test_signed_fresh_init_data_gives_the_user_id():
    assert check(sign(BOT_TOKEN, fields())) == 777


def test_signature_field_is_part_of_the_hash():
    # Newer clients also send `signature` (Ed25519, for third parties). For the
    # bot's own check it is a field like any other: Telegram's hash covers it.
    signed = sign(BOT_TOKEN, {**fields(), "signature": "c2lnbmF0dXJl-_" * 6})
    assert check(signed) == 777


def test_forged_hash_is_refused():
    signed = sign(BOT_TOKEN, fields())
    last = signed[-1]
    forged = signed[:-1] + ("0" if last != "0" else "1")
    with pytest.raises(InvalidInitData):
        check(forged)


def test_signed_with_another_bot_is_refused():
    with pytest.raises(InvalidInitData):
        check(sign("999:other-token", fields()))


def test_field_changed_after_signing_is_refused():
    signed = sign(BOT_TOKEN, fields(user_id=777))
    assert "777" in signed
    with pytest.raises(InvalidInitData):
        check(signed.replace("777", "778"))


def test_too_old_is_refused():
    with pytest.raises(InvalidInitData):
        check(sign(BOT_TOKEN, fields(at=NOW - timedelta(minutes=61))))


def test_just_within_age_is_accepted():
    assert check(sign(BOT_TOKEN, fields(at=NOW - timedelta(minutes=59)))) == 777


def test_from_the_future_is_refused():
    with pytest.raises(InvalidInitData):
        check(sign(BOT_TOKEN, fields(at=NOW + timedelta(minutes=2))))


def test_small_clock_skew_is_accepted():
    assert check(sign(BOT_TOKEN, fields(at=NOW + timedelta(seconds=30)))) == 777


def _without_user() -> str:
    data = fields()
    del data["user"]
    return sign(BOT_TOKEN, data)


@pytest.mark.parametrize(
    "init_data",
    [
        "",
        "garbage",
        urlencode(fields()),  # no hash
        _without_user(),
        sign(BOT_TOKEN, fields(user="not json")),
        sign(BOT_TOKEN, fields(user=json.dumps({"first_name": "Ann"}))),  # no id
        sign(BOT_TOKEN, {"user": json.dumps({"id": 777, "first_name": "Ann"})}),  # no auth_date
    ],
    ids=["empty", "garbage", "no-hash", "no-user", "user-not-json", "user-no-id", "no-auth-date"],
)
def test_malformed_is_refused(init_data):
    with pytest.raises(InvalidInitData):
        check(init_data)


def test_too_deeply_nested_user_is_refused():
    # Far past the depth any Python version's json reads (RecursionError).
    nested = '{"id": 777, "first_name": "Ann", "x": ' + "[" * 100_000 + "]" * 100_000 + "}"
    with pytest.raises(InvalidInitData):
        check(sign(BOT_TOKEN, fields(user=nested)))


# The library also reads auth_date as an ISO date; this one is NOW, no timezone.
NAIVE_AUTH_DATE = "2026-12-22T12:00:00"


def test_auth_date_without_timezone_is_refused():
    with pytest.raises(InvalidInitData):
        check(sign(BOT_TOKEN, {**fields(), "auth_date": NAIVE_AUTH_DATE}))


# telegram_accounts.telegram_user_id is a BIGINT.
LARGEST_ID = 9_223_372_036_854_775_807


@pytest.mark.parametrize("user_id", [LARGEST_ID + 1, 0, -1])
def test_impossible_user_id_is_refused(user_id):
    with pytest.raises(InvalidInitData):
        check(sign(BOT_TOKEN, fields(user_id=user_id)))


def test_largest_user_id_is_accepted():
    assert check(sign(BOT_TOKEN, fields(user_id=LARGEST_ID))) == LARGEST_ID


def test_max_age_setting_bounds(monkeypatch):
    from pydantic import ValidationError

    from app.core.config import Settings

    monkeypatch.delenv("TELEGRAM_INIT_DATA_MAX_AGE_MINUTES", raising=False)
    assert Settings(_env_file=None).TELEGRAM_INIT_DATA_MAX_AGE_MINUTES == 60
    for minutes in (0, 1441):
        with pytest.raises(ValidationError, match="TELEGRAM_INIT_DATA_MAX_AGE_MINUTES"):
            Settings(_env_file=None, TELEGRAM_INIT_DATA_MAX_AGE_MINUTES=minutes)


# The API: POST /api/v1/auth/telegram.

URL = "/api/v1/auth/telegram"


@pytest.fixture
def bot_configured(monkeypatch):
    from app.core.config import settings

    monkeypatch.setattr(settings, "TELEGRAM_BOT_TOKEN", BOT_TOKEN)
    monkeypatch.setattr(settings, "TELEGRAM_BOT_USERNAME", "taskflow_test_bot")


async def _link(db_engine, user_id: int, telegram_user_id: int = 777) -> None:
    from sqlalchemy import text

    async with db_engine.begin() as conn:
        await conn.execute(
            text(
                "INSERT INTO telegram_accounts (user_id, telegram_user_id, chat_id) "
                "VALUES (:user_id, :tg, :tg)"
            ),
            {"user_id": user_id, "tg": telegram_user_id},
        )


def _fresh(telegram_user_id: int = 777, bot_token: str = BOT_TOKEN) -> str:
    return sign(bot_token, fields(user_id=telegram_user_id, at=datetime.now(UTC)))


async def test_linked_user_signs_in(client, db_engine, user, bot_configured):
    await _link(db_engine, user["id"])

    r = await client.post(URL, json={"init_data": _fresh()})

    assert r.status_code == 200, r.text
    token = r.json()["access_token"]
    assert r.json()["token_type"] == "bearer"
    me = await client.get("/api/v1/users/me", headers={"Authorization": f"Bearer {token}"})
    assert me.status_code == 200
    assert me.json()["email"] == user["email"]


async def test_forged_signature_gets_401(client, db_engine, user, bot_configured):
    await _link(db_engine, user["id"])

    r = await client.post(URL, json={"init_data": _fresh(bot_token="999:other-token")})

    assert r.status_code == 401
    assert r.json()["error"]["code"] == "invalid_init_data"
    assert "access_token" not in r.text


async def test_signed_but_unreadable_gets_401(client, bot_configured):
    signed = sign(BOT_TOKEN, {**fields(), "auth_date": NAIVE_AUTH_DATE})

    r = await client.post(URL, json={"init_data": signed})

    assert r.status_code == 401
    assert r.json()["error"]["code"] == "invalid_init_data"


async def test_user_id_past_bigint_gets_401(client, bot_configured):
    largest = await client.post(URL, json={"init_data": _fresh(telegram_user_id=LARGEST_ID)})
    past = await client.post(URL, json={"init_data": _fresh(telegram_user_id=LARGEST_ID + 1)})

    assert largest.status_code == 403  # looked up, linked to no one
    assert past.status_code == 401
    assert past.json()["error"]["code"] == "invalid_init_data"


async def test_max_age_is_the_setting(client, db_engine, user, bot_configured, monkeypatch):
    from app.core.config import settings

    await _link(db_engine, user["id"])
    signed = sign(BOT_TOKEN, fields(at=datetime.now(UTC) - timedelta(minutes=45)))

    monkeypatch.setattr(settings, "TELEGRAM_INIT_DATA_MAX_AGE_MINUTES", 50)
    within = await client.post(URL, json={"init_data": signed})
    monkeypatch.setattr(settings, "TELEGRAM_INIT_DATA_MAX_AGE_MINUTES", 40)
    too_old = await client.post(URL, json={"init_data": signed})

    assert within.status_code == 200, within.text
    assert too_old.status_code == 401
    assert too_old.json()["error"]["code"] == "invalid_init_data"


async def test_not_linked_gets_403(client, db_engine, user, bot_configured):
    await _link(db_engine, user["id"], telegram_user_id=777)

    r = await client.post(URL, json={"init_data": _fresh(telegram_user_id=555)})

    assert r.status_code == 403
    assert r.json()["error"]["code"] == "telegram_not_linked"


async def test_unlinked_after_logout_all_gets_403(client, db_engine, user, bot_configured):
    await _link(db_engine, user["id"])
    out = await client.post("/api/v1/auth/logout-all", headers=user["headers"])
    assert out.status_code == 204

    r = await client.post(URL, json={"init_data": _fresh()})

    assert r.status_code == 403
    assert r.json()["error"]["code"] == "telegram_not_linked"


async def test_bot_not_configured_gets_503(client, db_engine, user):
    await _link(db_engine, user["id"])

    r = await client.post(URL, json={"init_data": _fresh()})

    assert r.status_code == 503


async def test_huge_init_data_gets_422(client, bot_configured):
    r = await client.post(URL, json={"init_data": "a" * 4097})

    assert r.status_code == 422


async def test_telegram_login_is_rate_limited(client, db_engine, user, bot_configured, monkeypatch):
    from app.core.config import settings

    await _link(db_engine, user["id"])
    monkeypatch.setattr(settings, "RATE_LIMIT_ENABLED", True)
    monkeypatch.setattr(settings, "RATE_LIMIT_LOGIN_PER_IP", 1)

    first = await client.post(URL, json={"init_data": "garbage"})
    second = await client.post(URL, json={"init_data": _fresh()})

    assert first.status_code == 401
    assert second.status_code == 429
