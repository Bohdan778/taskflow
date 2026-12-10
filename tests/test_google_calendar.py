"""Connecting a Google account (#38): settings, the OAuth flow, the API."""

import logging
import time
from datetime import datetime
from urllib.parse import parse_qs, urlsplit

import jwt
import pytest
import pytest_asyncio
from aiohttp.test_utils import TestServer
from cryptography.fernet import Fernet
from pydantic import ValidationError
from sqlalchemy import text

from app.core import encryption
from app.core.config import Settings, settings
from app.modules.integrations import google
from tests.google_fake import CLIENT_ID, CLIENT_SECRET, REDIRECT_URI, FakeGoogle

KEY = Fernet.generate_key().decode()


# --- settings --------------------------------------------------------------


def _settings(**values) -> Settings:
    unset = {"GOOGLE_CLIENT_ID": "", "GOOGLE_CLIENT_SECRET": "", "CREDENTIALS_ENCRYPTION_KEY": ""}
    return Settings(_env_file=None, **{**unset, **values})


def test_google_is_off_by_default_and_blank_is_unset():
    off = _settings()

    assert off.GOOGLE_CLIENT_ID is None
    assert off.CREDENTIALS_ENCRYPTION_KEY is None
    assert off.google_enabled is False


def test_google_is_on_with_client_and_key():
    on = _settings(
        GOOGLE_CLIENT_ID="id", GOOGLE_CLIENT_SECRET="secret", CREDENTIALS_ENCRYPTION_KEY=KEY
    )

    assert on.google_enabled is True
    assert on.GOOGLE_REDIRECT_URI == "http://localhost:5173/settings/google-calendar/callback"


@pytest.mark.parametrize(
    ("values", "missing"),
    [
        ({"GOOGLE_CLIENT_ID": "id", "CREDENTIALS_ENCRYPTION_KEY": KEY}, "GOOGLE_CLIENT_SECRET"),
        ({"GOOGLE_CLIENT_SECRET": "s", "CREDENTIALS_ENCRYPTION_KEY": KEY}, "GOOGLE_CLIENT_ID"),
        ({"GOOGLE_CLIENT_ID": "id", "GOOGLE_CLIENT_SECRET": "s"}, "CREDENTIALS_ENCRYPTION_KEY"),
    ],
)
def test_half_configured_google_is_refused_and_names_what_is_missing(values, missing):
    with pytest.raises(ValidationError, match=f"missing: {missing}"):
        _settings(**values)


def test_the_encryption_key_alone_is_fine():
    assert _settings(CREDENTIALS_ENCRYPTION_KEY=KEY).google_enabled is False


def test_a_blank_redirect_address_is_the_default():
    default = _settings().GOOGLE_REDIRECT_URI

    assert default.startswith("http://localhost:5173/")
    assert _settings(GOOGLE_REDIRECT_URI=" ").GOOGLE_REDIRECT_URI == default


def test_a_redirect_address_that_is_no_url_is_refused():
    with pytest.raises(ValidationError, match="GOOGLE_REDIRECT_URI"):
        _settings(GOOGLE_REDIRECT_URI="taskflow.example.com/settings/google-calendar/callback")


def test_a_malformed_encryption_key_is_refused_without_showing_it():
    with pytest.raises(ValidationError, match="Fernet") as error:
        _settings(CREDENTIALS_ENCRYPTION_KEY="my-own-passphrase")
    # get_settings prints each error's loc and msg.
    assert "my-own-passphrase" not in str([e["msg"] for e in error.value.errors()])


# --- the flow, through the API ---------------------------------------------

URL = "/api/v1/integrations/google-calendar"
EVENTS_SCOPE = "https://www.googleapis.com/auth/calendar.events.owned"


@pytest.fixture
def google_configured(monkeypatch):
    monkeypatch.setattr(settings, "GOOGLE_CLIENT_ID", CLIENT_ID)
    monkeypatch.setattr(settings, "GOOGLE_CLIENT_SECRET", CLIENT_SECRET)
    monkeypatch.setattr(settings, "GOOGLE_REDIRECT_URI", REDIRECT_URI)
    monkeypatch.setattr(settings, "CREDENTIALS_ENCRYPTION_KEY", KEY)


@pytest_asyncio.fixture
async def fake(google_configured, monkeypatch):
    fake = FakeGoogle()
    async with TestServer(fake.app()) as server:
        monkeypatch.setattr(google, "TOKEN_URL", str(server.make_url("/token")))
        monkeypatch.setattr(google, "REVOKE_URL", str(server.make_url("/revoke")))
        yield fake


async def _authorize(client, user) -> str:
    r = await client.post(f"{URL}/authorize", headers=user["headers"])
    assert r.status_code == 200, r.text
    return r.json()["url"]


async def _callback(client, user, code: str, state: str):
    return await client.post(
        f"{URL}/callback", headers=user["headers"], json={"code": code, "state": state}
    )


async def _connect(client, user, fake) -> None:
    r = await _callback(client, user, *fake.consent(await _authorize(client, user)))
    assert r.status_code == 200, r.text


async def _status(client, user) -> dict:
    r = await client.get(URL, headers=user["headers"])
    assert r.status_code == 200, r.text
    return r.json()


async def _rows(db_engine) -> list:
    async with db_engine.connect() as conn:
        return list(await conn.execute(text("SELECT * FROM integrations ORDER BY user_id")))


async def test_authorize_url_asks_for_the_events_scope_and_offline_access(client, user, fake):
    url = await _authorize(client, user)

    assert url.startswith("https://accounts.google.com/o/oauth2/v2/auth?")
    asked = {k: v[0] for k, v in parse_qs(urlsplit(url).query).items()}
    assert asked["scope"].split() == ["openid", "email", EVENTS_SCOPE]
    assert asked["access_type"] == "offline"
    assert CLIENT_SECRET not in url


async def test_connecting_stores_the_account_and_an_encrypted_token(client, db_engine, user, fake):
    code, state = fake.consent(await _authorize(client, user))
    r = await _callback(client, user, code, state)

    assert r.status_code == 200, r.text
    body = r.json()
    assert datetime.fromisoformat(body.pop("connected_at")).tzinfo is not None
    assert body == {"available": True, "status": "connected", "email": "ann@gmail.com"}
    assert (await _status(client, user))["status"] == "connected"
    [row] = await _rows(db_engine)
    assert (row.user_id, row.provider, row.status) == (user["id"], "google_calendar", "connected")
    assert (row.last_synced_at, row.last_error) == (None, None)
    [refresh_token] = fake.refresh_tokens
    assert refresh_token not in str(tuple(row))
    assert encryption.decrypt(row.encrypted_refresh_token) == refresh_token


async def test_status_before_connecting(client, user, fake):
    assert await _status(client, user) == {
        "available": True,
        "status": None,
        "email": None,
        "connected_at": None,
    }


async def test_not_configured(client, user):
    assert (await _status(client, user))["available"] is False
    for r in (
        await client.post(f"{URL}/authorize", headers=user["headers"]),
        await _callback(client, user, "code", "state"),
    ):
        assert r.status_code == 503, r.text
        assert r.json()["error"]["message"] == "Google Calendar is not configured"


async def test_connecting_again_replaces_the_token_and_clears_the_error(
    client, db_engine, user, fake
):
    await _connect(client, user, fake)
    async with db_engine.begin() as conn:
        await conn.execute(
            text(
                "UPDATE integrations SET status = 'reconnect_required', last_error = 'x', "
                "connected_at = now() - interval '1 day'"
            )
        )
    assert (await _status(client, user))["status"] == "reconnect_required"
    [old] = await _rows(db_engine)
    fake.email = "bob@gmail.com"

    await _connect(client, user, fake)

    [row] = await _rows(db_engine)
    assert (row.status, row.account_email, row.last_error) == ("connected", "bob@gmail.com", None)
    assert encryption.decrypt(row.encrypted_refresh_token) == list(fake.refresh_tokens)[1]
    assert row.connected_at > old.connected_at


@pytest.mark.parametrize("same_account", [True, False])
async def test_connecting_another_account_gives_the_first_one_up(
    client, db_engine, user, fake, same_account
):
    await _connect(client, user, fake)
    [first] = fake.refresh_tokens
    if not same_account:
        fake.account = "1002"

    await _connect(client, user, fake)

    # Revoking the same account would cancel its new token too.
    assert fake.revoked == (set() if same_account else {first})
    [row] = await _rows(db_engine)
    assert row.account_id == fake.account
    assert encryption.decrypt(row.encrypted_refresh_token) not in fake.revoked


async def test_another_user_cannot_finish_the_flow(client, db_engine, user, other_user, fake):
    # Someone sends a victim the Google link of their own flow: the victim's
    # calendar must not end up in the sender's account, nor the other way.
    code, state = fake.consent(await _authorize(client, user))

    r = await _callback(client, other_user, code, state)

    assert r.status_code == 400, r.text
    assert "Connect again" in r.json()["error"]["message"]
    assert await _rows(db_engine) == []
    assert code in fake.codes  # Google was not even asked


async def test_the_flow_expires_in_ten_minutes(client, db_engine, user, fake, monkeypatch):
    code, state = fake.consent(await _authorize(client, user))
    now = time.time()
    monkeypatch.setattr(time, "time", lambda: now + 602)

    r = await _callback(client, user, code, state)

    assert r.status_code == 400, r.text
    assert await _rows(db_engine) == []


async def test_a_made_up_state_is_refused(client, user, fake):
    code, _ = fake.consent(await _authorize(client, user))

    assert (await _callback(client, user, code, "made-up")).status_code == 400


async def test_a_code_works_once(client, user, fake):
    code, state = fake.consent(await _authorize(client, user))
    assert (await _callback(client, user, code, state)).status_code == 200

    again = await _callback(client, user, code, state)

    assert again.status_code == 400, again.text
    assert (await _status(client, user))["status"] == "connected"


async def test_without_the_calendar_permission_nothing_is_connected(client, db_engine, user, fake):
    # Google lets the user untick a permission and still agree to the rest.
    fake.granted = "openid https://www.googleapis.com/auth/userinfo.email"
    code, state = fake.consent(await _authorize(client, user))

    r = await _callback(client, user, code, state)

    assert r.status_code == 400, r.text
    assert "permission" in r.json()["error"]["message"]
    assert await _rows(db_engine) == []
    # TaskFlow keeps no access it does not use.
    assert len(fake.refresh_tokens) == 1
    assert fake.revoked == set(fake.refresh_tokens)


async def test_refusing_the_calendar_later_leaves_the_connection_working(
    client, db_engine, user, fake
):
    # A connected user goes through Google again (an old tab) and unticks the
    # calendar. Revoking that access would take the connected one with it.
    await _connect(client, user, fake)
    fake.granted = "openid"

    r = await _callback(client, user, *fake.consent(await _authorize(client, user)))

    assert r.status_code == 400, r.text
    assert (await _status(client, user))["status"] == "connected"
    assert fake.revoked == set()


@pytest.mark.parametrize(
    "odd",
    [
        {"refresh_token": None},
        {"refresh_token": ""},
        {"scope": None},
        {"id_token": None},
        {"id_token": ["x"]},
        {"id_token": jwt.encode({"email": "ann@gmail.com"}, "k" * 32)},  # no account
    ],
    ids=str,
)
async def test_an_odd_answer_from_google_is_a_502(client, db_engine, user, fake, odd):
    fake.odd = odd

    r = await _callback(client, user, *fake.consent(await _authorize(client, user)))

    assert r.status_code == 502, r.text
    assert await _rows(db_engine) == []


@pytest.mark.parametrize(
    "email", [None, ["ann@gmail.com"], "a" * 321], ids=["none", "list", "long"]
)
async def test_an_account_without_a_usable_email_still_connects(client, user, fake, email):
    fake.email = email
    await _connect(client, user, fake)

    status = await _status(client, user)
    assert (status["status"], status["email"]) == ("connected", None)


@pytest.mark.parametrize("failure", ["broken", "down", "wrong secret"])
async def test_google_failing_is_a_502_without_secrets_in_the_log(
    client, db_engine, user, fake, monkeypatch, caplog, failure
):
    code, state = fake.consent(await _authorize(client, user))
    if failure == "broken":
        fake.broken = 500
    elif failure == "down":
        monkeypatch.setattr(google, "TOKEN_URL", "http://127.0.0.1:1/token")
    else:
        monkeypatch.setattr(settings, "GOOGLE_CLIENT_SECRET", "wrong-secret")

    with caplog.at_level(logging.DEBUG, logger="app"):
        r = await _callback(client, user, code, state)

    assert r.status_code == 502, r.text
    assert await _rows(db_engine) == []
    assert "Google" in caplog.text
    for secret in (code, state, settings.GOOGLE_CLIENT_SECRET):
        assert secret not in caplog.text


# --- disconnecting ---------------------------------------------------------


async def test_disconnect_forgets_the_token_and_revokes_it(client, db_engine, user, fake):
    await _connect(client, user, fake)

    r = await client.delete(URL, headers=user["headers"])

    assert r.status_code == 204, r.text
    assert await _rows(db_engine) == []
    assert len(fake.refresh_tokens) == 1
    assert fake.revoked == set(fake.refresh_tokens)
    assert (await _status(client, user))["status"] is None
    again = await client.delete(URL, headers=user["headers"])
    assert again.status_code == 204, again.text


@pytest.mark.parametrize("failure", ["google down", "already revoked", "key changed", "no key"])
async def test_disconnect_works_whatever_google_says(
    client, db_engine, user, fake, monkeypatch, caplog, failure
):
    await _connect(client, user, fake)
    if failure == "google down":
        monkeypatch.setattr(google, "REVOKE_URL", "http://127.0.0.1:1/revoke")
    elif failure == "already revoked":  # in the Google account's own settings
        fake.revoked.update(fake.refresh_tokens)
    else:
        key = None if failure == "no key" else Fernet.generate_key().decode()
        monkeypatch.setattr(settings, "CREDENTIALS_ENCRYPTION_KEY", key)

    r = await client.delete(URL, headers=user["headers"])

    assert r.status_code == 204, r.text
    assert await _rows(db_engine) == []
    # The log says so when Google still has the access, and only then.
    assert ("not revoked" in caplog.text) is (failure != "already revoked")
    assert next(iter(fake.refresh_tokens)) not in caplog.text


async def test_disconnect_keeps_an_account_another_user_connected(
    client, db_engine, user, other_user, fake
):
    # Google takes back all access to an account at once: the other user's
    # connection would die with this one.
    await _connect(client, user, fake)
    await _connect(client, other_user, fake)

    await client.delete(URL, headers=user["headers"])

    assert [row.user_id for row in await _rows(db_engine)] == [other_user["id"]]
    assert fake.revoked == set()
    # The last one to leave gives the access up.
    await client.delete(URL, headers=other_user["headers"])
    assert fake.revoked == set(fake.refresh_tokens)


async def test_users_do_not_see_or_remove_each_others_connection(
    client, db_engine, user, other_user, fake
):
    await _connect(client, user, fake)

    assert (await _status(client, other_user))["status"] is None
    await client.delete(URL, headers=other_user["headers"])

    assert [row.user_id for row in await _rows(db_engine)] == [user["id"]]
    assert fake.revoked == set()


async def test_connection_goes_with_the_user(client, db_engine, user, fake):
    await _connect(client, user, fake)
    async with db_engine.begin() as conn:
        await conn.execute(text("DELETE FROM users WHERE id = :id"), {"id": user["id"]})

    assert await _rows(db_engine) == []
