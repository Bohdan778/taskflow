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
    return checked_telegram_user_id(init_data, bot_token=BOT_TOKEN, now=NOW)


def test_signed_fresh_init_data_gives_the_user_id():
    assert check(sign(BOT_TOKEN, fields())) == 777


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


def test_max_age_setting_bounds():
    from pydantic import ValidationError

    from app.core.config import Settings

    assert Settings(_env_file=None).TELEGRAM_INIT_DATA_MAX_AGE_MINUTES == 60
    for minutes in (0, 1441):
        with pytest.raises(ValidationError, match="TELEGRAM_INIT_DATA_MAX_AGE_MINUTES"):
            Settings(_env_file=None, TELEGRAM_INIT_DATA_MAX_AGE_MINUTES=minutes)
