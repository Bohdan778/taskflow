"""Telegram account linking (#30): one-time tokens, /start <token>, the API."""

import asyncio
import hashlib
import re
from datetime import datetime, timedelta

import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import async_sessionmaker

from app.core.config import settings
from app.modules.mail.messages import MailKind, build
from app.modules.telegram import bot, service
from app.modules.telegram.service import LinkResult
from app.modules.users.models import User
from app.modules.users.service import SessionEnded
from tests.telegram_fake import feed, message_update


async def _sql(db_engine, query: str, **params) -> list:
    async with db_engine.begin() as conn:
        result = await conn.execute(text(query), params)
        return list(result) if result.returns_rows else []


async def test_tables_exist_and_cascade_with_user(db_engine, user):
    await _sql(
        db_engine,
        "INSERT INTO telegram_accounts (user_id, telegram_user_id, chat_id, username) "
        "VALUES (:id, 777, 777, 'someone')",
        id=user["id"],
    )
    await _sql(
        db_engine,
        "INSERT INTO telegram_link_tokens (token_hash, user_id, expires_at) "
        "VALUES (:h, :id, now() + interval '10 minutes')",
        h="a" * 64,
        id=user["id"],
    )

    await _sql(db_engine, "DELETE FROM users WHERE id = :id", id=user["id"])

    assert await _sql(db_engine, "SELECT user_id FROM telegram_accounts") == []
    assert await _sql(db_engine, "SELECT user_id FROM telegram_link_tokens") == []


def test_bot_settings_blank_is_unset_and_username_loses_at():
    from app.core.config import Settings

    blank = Settings(TELEGRAM_BOT_TOKEN="", TELEGRAM_BOT_USERNAME=" ")
    assert blank.TELEGRAM_BOT_TOKEN is None
    assert blank.TELEGRAM_BOT_USERNAME is None
    assert blank.telegram_enabled is False

    set_ = Settings(TELEGRAM_BOT_TOKEN="123:abc", TELEGRAM_BOT_USERNAME="@taskflow_bot")
    assert set_.TELEGRAM_BOT_USERNAME == "taskflow_bot"
    assert set_.telegram_enabled is True


@pytest.mark.parametrize("minutes", [0, 1441, 100_000])
def test_link_ttl_out_of_range_is_refused(minutes):
    # #158: above a day, nobody waits for the link; far above, the browser's
    # setTimeout overflows (2^31 ms) and drops the link at once.
    from pydantic import ValidationError

    from app.core.config import Settings

    with pytest.raises(ValidationError, match="TELEGRAM_LINK_TOKEN_TTL_MINUTES"):
        Settings(_env_file=None, TELEGRAM_LINK_TOKEN_TTL_MINUTES=minutes)


def test_link_ttl_of_a_day_is_allowed():
    from app.core.config import Settings

    day = Settings(_env_file=None, TELEGRAM_LINK_TOKEN_TTL_MINUTES=1440)
    assert day.TELEGRAM_LINK_TOKEN_TTL_MINUTES == 1440


# --- service ---------------------------------------------------------------


@pytest.fixture
def sessions(db_engine):
    return async_sessionmaker(db_engine, expire_on_commit=False)


async def _token(sessions, user_id: int) -> str:
    async with sessions() as s:
        token, _ = await service.create_link_token(s, user_id, token_version=0)
        await s.commit()
        return token


async def _link(
    sessions, token: str, telegram_user_id: int = 777, username: str | None = "someone"
) -> LinkResult:
    async with sessions() as s:
        result = await service.link_account(
            s,
            token,
            telegram_user_id=telegram_user_id,
            chat_id=telegram_user_id,
            username=username,
        )
        await s.commit()
        return result.result


async def _accounts(db_engine) -> list[tuple]:
    rows = await _sql(
        db_engine,
        "SELECT user_id, telegram_user_id, chat_id, username FROM telegram_accounts "
        "ORDER BY user_id",
    )
    return [tuple(r) for r in rows]


async def test_link_with_token_links_account(sessions, db_engine, user):
    token = await _token(sessions, user["id"])

    assert await _link(sessions, token) == LinkResult.LINKED
    assert await _accounts(db_engine) == [(user["id"], 777, 777, "someone")]


async def test_token_is_single_use(sessions, user):
    token = await _token(sessions, user["id"])
    await _link(sessions, token)

    assert await _link(sessions, token, telegram_user_id=888) == LinkResult.INVALID


async def test_unknown_token_refused(sessions, db_engine, user):
    assert await _link(sessions, "no-such-token") == LinkResult.INVALID
    assert await _accounts(db_engine) == []


async def test_expired_token_refused(sessions, db_engine, user):
    token = await _token(sessions, user["id"])
    await _sql(
        db_engine, "UPDATE telegram_link_tokens SET expires_at = now() - interval '1 second'"
    )

    assert await _link(sessions, token) == LinkResult.INVALID
    assert await _accounts(db_engine) == []


async def test_token_expires_after_ttl_on_database_clock(sessions, db_engine, user):
    async with sessions() as s:
        _, expires_at = await service.create_link_token(s, user["id"], token_version=0)
        await s.commit()
    [(now,)] = await _sql(db_engine, "SELECT now()")

    assert timedelta(minutes=9, seconds=55) < expires_at - now <= timedelta(minutes=10)


async def test_new_token_replaces_old(sessions, user):
    old = await _token(sessions, user["id"])
    new = await _token(sessions, user["id"])

    assert await _link(sessions, old) == LinkResult.INVALID
    assert await _link(sessions, new) == LinkResult.LINKED


async def test_new_token_leaves_other_users_tokens(sessions, user, other_user):
    others = await _token(sessions, other_user["id"])
    await _token(sessions, user["id"])

    assert await _link(sessions, others) == LinkResult.LINKED


async def test_token_stored_hashed(sessions, db_engine, user):
    token = await _token(sessions, user["id"])

    rows = await _sql(db_engine, "SELECT token_hash FROM telegram_link_tokens")
    assert [r.token_hash for r in rows] == [hashlib.sha256(token.encode()).hexdigest()]


async def test_token_fits_telegram_start_parameter(sessions, user):
    token = await _token(sessions, user["id"])

    # Telegram passes ?start= on only when it is 1-64 of A-Z a-z 0-9 _ -.
    assert re.fullmatch(r"[A-Za-z0-9_-]{1,64}", token)


async def test_token_used_concurrently_links_once(sessions, db_engine, user):
    token = await _token(sessions, user["id"])

    results = await asyncio.gather(
        _link(sessions, token, telegram_user_id=777), _link(sessions, token, telegram_user_id=888)
    )

    assert sorted(results) == sorted([LinkResult.LINKED, LinkResult.INVALID])
    assert len(await _accounts(db_engine)) == 1


async def test_relink_moves_from_other_user(sessions, db_engine, user, other_user):
    await _link(sessions, await _token(sessions, other_user["id"]), telegram_user_id=777)

    result = await _link(sessions, await _token(sessions, user["id"]), telegram_user_id=777)

    assert result == LinkResult.MOVED
    assert await _accounts(db_engine) == [(user["id"], 777, 777, "someone")]


async def test_relink_replaces_own_telegram(sessions, db_engine, user):
    await _link(sessions, await _token(sessions, user["id"]), telegram_user_id=777)

    result = await _link(sessions, await _token(sessions, user["id"]), telegram_user_id=888)

    assert result == LinkResult.LINKED
    assert await _accounts(db_engine) == [(user["id"], 888, 888, "someone")]


async def test_link_without_username(sessions, db_engine, user):
    await _link(sessions, await _token(sessions, user["id"]), username=None)

    assert await _accounts(db_engine) == [(user["id"], 777, 777, None)]


async def test_get_account_and_unlink(sessions, db_engine, user):
    await _link(sessions, await _token(sessions, user["id"]))

    async with sessions() as s:
        account = await service.get_account(s, user["id"])
        assert account is not None and account.telegram_user_id == 777
        await service.unlink(s, user["id"])
        await service.unlink(s, user["id"])  # not linked any more: no error
        await s.commit()
        assert await service.get_account(s, user["id"]) is None
    assert await _accounts(db_engine) == []


async def test_unlink_also_voids_an_unfinished_link_token(sessions, db_engine, user, other_user):
    """A link started before unlinking (#313) must not link afterwards; another
    user's unfinished link stays."""
    pending = await _token(sessions, user["id"])
    others = await _token(sessions, other_user["id"])

    async with sessions() as s:
        await service.unlink(s, user["id"])
        await s.commit()

    assert await _link(sessions, pending) == LinkResult.INVALID
    assert await _accounts(db_engine) == []
    assert await _link(sessions, others, telegram_user_id=888) == LinkResult.LINKED


async def test_a_link_finishing_while_unlinking_does_not_survive(sessions, db_engine, user):
    """unlink deletes the tokens before the account (#313): a link_account
    under way holds its token's row, so unlink waits for it and then removes
    the account it made. In the other order the new account would stay."""
    token = await _token(sessions, user["id"])

    async with sessions() as linking:
        result = await service.link_account(
            linking, token, telegram_user_id=777, chat_id=777, username=None
        )
        assert result.result == LinkResult.LINKED

        async def unlink():
            async with sessions() as s:
                await service.unlink(s, user["id"])
                await s.commit()

        unlinking = asyncio.create_task(unlink())
        await asyncio.sleep(0.5)
        assert not unlinking.done()  # waits for the link's token row
        await linking.commit()
    await asyncio.wait_for(unlinking, 10)

    assert await _accounts(db_engine) == []


async def test_two_users_link_one_telegram_at_once(sessions, db_engine, user, other_user):
    tokens = [await _token(sessions, user["id"]), await _token(sessions, other_user["id"])]

    for _ in range(5):
        results = await asyncio.gather(*(_link(sessions, t) for t in tokens))
        assert set(results) <= {LinkResult.LINKED, LinkResult.MOVED}
        assert len(await _accounts(db_engine)) == 1
        tokens = [await _token(sessions, user["id"]), await _token(sessions, other_user["id"])]


# --- API -------------------------------------------------------------------

URL = "/api/v1/telegram"
PASSWORD = "tram-violet-36"  # of the users in conftest.py


@pytest.fixture
def bot_configured(monkeypatch):
    monkeypatch.setattr(settings, "TELEGRAM_BOT_TOKEN", "42:test-token")
    monkeypatch.setattr(settings, "TELEGRAM_BOT_USERNAME", "taskflow_test_bot")


@pytest.fixture
def bot_not_configured(monkeypatch):
    monkeypatch.setattr(settings, "TELEGRAM_BOT_TOKEN", None)
    monkeypatch.setattr(settings, "TELEGRAM_BOT_USERNAME", None)


def _token_from(url: str) -> str:
    prefix = "https://t.me/taskflow_test_bot?start="
    assert url.startswith(prefix), url
    return url.removeprefix(prefix)


async def _ask_link(client, user, password: str = PASSWORD):
    return await client.post(
        f"{URL}/link-token", headers=user["headers"], json={"password": password}
    )


async def _tokens(db_engine) -> list:
    return await _sql(db_engine, "SELECT token_hash FROM telegram_link_tokens")


async def test_link_token_url_and_expiry(client, db_engine, user, bot_configured):
    r = await _ask_link(client, user)

    assert r.status_code == 201, r.text
    body = r.json()
    assert set(body) == {"url", "expires_at", "expires_in"}
    token = _token_from(body["url"])
    [(now,)] = await _sql(db_engine, "SELECT now()")
    expires_at = datetime.fromisoformat(body["expires_at"])
    assert timedelta(minutes=9, seconds=55) < expires_at - now <= timedelta(minutes=10)
    # #158: the lifetime itself, for a client whose clock is not the server's.
    assert body["expires_in"] == 600
    rows = await _sql(db_engine, "SELECT token_hash FROM telegram_link_tokens")
    assert [r.token_hash for r in rows] == [hashlib.sha256(token.encode()).hexdigest()]


async def test_link_token_503_when_bot_not_configured(client, db_engine, user, bot_not_configured):
    r = await _ask_link(client, user)

    assert r.status_code == 503, r.text
    assert r.json()["error"]["message"] == "Telegram bot is not configured"
    assert await _sql(db_engine, "SELECT token_hash FROM telegram_link_tokens") == []


async def test_link_token_needs_the_password(client, db_engine, user, bot_configured):
    # #401: a stolen session token alone links nothing.
    r = await client.post(f"{URL}/link-token", headers=user["headers"])
    assert r.status_code == 422, r.text

    r = await _ask_link(client, user, "wrong-password")
    assert r.status_code == 400, r.text
    assert r.json()["error"]["code"] == "wrong_password"
    assert await _tokens(db_engine) == []


async def test_a_wrong_password_keeps_the_earlier_link(client, sessions, user, bot_configured):
    token = await _token(sessions, user["id"])

    assert (await _ask_link(client, user, "wrong-password")).status_code == 400

    assert await _link(sessions, token) == LinkResult.LINKED


async def test_a_user_without_a_password_sets_one_first(client, db_engine, user, bot_configured):
    await _sql(db_engine, "UPDATE users SET password_hash = NULL WHERE id = :id", id=user["id"])

    r = await _ask_link(client, user)

    assert r.status_code == 409, r.text
    assert r.json()["error"]["code"] == "no_password"
    assert await _tokens(db_engine) == []


async def test_link_token_password_tries_are_limited(
    client, db_engine, user, bot_configured, monkeypatch
):
    monkeypatch.setattr(settings, "RATE_LIMIT_ENABLED", True)
    monkeypatch.setattr(settings, "RATE_LIMIT_PASSWORD_CHANGE_PER_USER", 2)
    for _ in range(2):
        assert (await _ask_link(client, user, "wrong-password")).status_code == 400

    assert (await _ask_link(client, user)).status_code == 429
    assert await _tokens(db_engine) == []
    # One limit for every place that asks for the password.
    r = await client.post(
        "/api/v1/auth/change-password",
        headers=user["headers"],
        json={"current_password": PASSWORD, "new_password": "marble-heron-lantern-58"},
    )
    assert r.status_code == 429, r.text


async def test_the_right_password_clears_the_limit(client, user, bot_configured, monkeypatch):
    monkeypatch.setattr(settings, "RATE_LIMIT_ENABLED", True)
    monkeypatch.setattr(settings, "RATE_LIMIT_PASSWORD_CHANGE_PER_USER", 2)

    answers = [
        (await _ask_link(client, user, password)).status_code
        for password in ("wrong-password", PASSWORD) * 2
    ]

    assert answers == [400, 201, 400, 201]


async def test_no_link_when_sessions_end_meanwhile(sessions, db_engine, user):
    async with sessions() as s:
        stale = await s.get(User, user["id"])
        await _sql(
            db_engine,
            "UPDATE users SET token_version = token_version + 1 WHERE id = :id",
            id=user["id"],
        )
        with pytest.raises(SessionEnded):
            await service.start_link(s, stale, PASSWORD)
        await s.rollback()
    assert await _tokens(db_engine) == []


async def test_a_session_ended_meanwhile_is_a_401(
    client, db_engine, user, bot_configured, monkeypatch
):
    # Log out of all devices lands while the password is being checked.
    verify = service.verify_password

    async def slow_verify(*args) -> bool:
        await _sql(
            db_engine,
            "UPDATE users SET token_version = token_version + 1 WHERE id = :id",
            id=user["id"],
        )
        return await verify(*args)

    monkeypatch.setattr(service, "verify_password", slow_verify)

    r = await _ask_link(client, user)

    assert r.status_code == 401, r.text
    assert await _tokens(db_engine) == []


async def test_status_not_linked(client, user, bot_configured):
    r = await client.get(URL, headers=user["headers"])

    assert r.status_code == 200, r.text
    assert r.json() == {"available": True, "linked": False, "username": None, "linked_at": None}


async def test_status_says_unavailable_without_bot(client, user, bot_not_configured):
    r = await client.get(URL, headers=user["headers"])

    assert r.json()["available"] is False


async def test_status_after_link(client, sessions, user, bot_configured):
    r = await _ask_link(client, user)
    await _link(sessions, _token_from(r.json()["url"]), username="someone")

    body = (await client.get(URL, headers=user["headers"])).json()

    assert body["linked"] is True
    assert body["username"] == "someone"
    assert datetime.fromisoformat(body["linked_at"]).tzinfo is not None


async def test_delete_unlinks(client, sessions, db_engine, user, bot_configured):
    await _link(sessions, await _token(sessions, user["id"]))

    r = await client.delete(URL, headers=user["headers"])

    assert r.status_code == 204, r.text
    assert await _accounts(db_engine) == []
    again = await client.delete(URL, headers=user["headers"])
    assert again.status_code == 204, again.text


async def test_other_user_does_not_see_or_remove_the_link(
    client, sessions, db_engine, user, other_user, bot_configured
):
    await _link(sessions, await _token(sessions, user["id"]))

    status = (await client.get(URL, headers=other_user["headers"])).json()
    await client.delete(URL, headers=other_user["headers"])

    assert status["linked"] is False
    assert len(await _accounts(db_engine)) == 1


@pytest.mark.parametrize(
    ("method", "path"), [("GET", URL), ("POST", f"{URL}/link-token"), ("DELETE", URL)]
)
async def test_requires_auth(client, method, path):
    r = await client.request(method, path)

    assert r.status_code == 401, r.text


# --- the email to the owner (#401) -------------------------------------------


async def _confirm_email(db_engine, *users) -> None:
    for u in users:
        await _sql(
            db_engine, "UPDATE users SET email_verified_at = now() WHERE id = :id", id=u["id"]
        )


async def _emailed(db_engine) -> list[int]:
    """Whom an email about a linked Telegram is stored for, in order."""
    rows = await _sql(
        db_engine,
        "SELECT user_id FROM notifications WHERE type = 'email.telegram_linked' ORDER BY id",
    )
    return [r.user_id for r in rows]


async def test_the_owner_hears_of_a_linked_telegram(sessions, db_engine, user, mail_server):
    await _confirm_email(db_engine, user)
    token = await _token(sessions, user["id"])
    assert await _emailed(db_engine) == []  # nothing is linked yet

    await _link(sessions, token)

    assert await _emailed(db_engine) == [user["id"]]


async def test_the_owner_hears_of_a_replaced_telegram(sessions, db_engine, user, mail_server):
    await _confirm_email(db_engine, user)
    await _link(sessions, await _token(sessions, user["id"]), telegram_user_id=777)

    await _link(sessions, await _token(sessions, user["id"]), telegram_user_id=888)

    assert await _emailed(db_engine) == [user["id"]] * 2


async def test_a_moved_telegram_tells_its_new_account(
    sessions, db_engine, user, other_user, mail_server
):
    await _link(sessions, await _token(sessions, user["id"]))
    await _confirm_email(db_engine, user, other_user)

    assert await _link(sessions, await _token(sessions, other_user["id"])) == LinkResult.MOVED

    assert await _emailed(db_engine) == [other_user["id"]]


async def test_an_unconfirmed_address_hears_nothing(sessions, db_engine, user, mail_server):
    assert await _link(sessions, await _token(sessions, user["id"])) == LinkResult.LINKED

    assert await _emailed(db_engine) == []


async def test_an_expired_link_sends_nothing(sessions, db_engine, user, mail_server):
    await _confirm_email(db_engine, user)
    token = await _token(sessions, user["id"])
    await _sql(db_engine, "UPDATE telegram_link_tokens SET expires_at = now()")

    assert await _link(sessions, token) == LinkResult.INVALID

    assert await _emailed(db_engine) == []


async def test_linking_works_without_emails(sessions, db_engine, user):
    await _confirm_email(db_engine, user)

    assert await _link(sessions, await _token(sessions, user["id"])) == LinkResult.LINKED

    assert await _emailed(db_engine) == []


def test_the_telegram_email_says_how_to_undo_it():
    message = build(MailKind.TELEGRAM_LINKED, "user@example.com")

    assert message["Subject"] == "Telegram was connected to your TaskFlow account"
    text_ = message.get_content()
    assert "A Telegram account can now sign in" in text_
    assert f"{settings.APP_URL}/forgot-password" in text_
    assert "disconnects Telegram" in text_


# --- bot -------------------------------------------------------------------


async def test_start_reply_texts(sessions, user, other_user):
    async def reply(payload: str | None) -> str:
        async with sessions() as s:
            return await bot.start_reply(
                s, payload, telegram_user_id=777, chat_id=777, username=None
            )

    assert await reply(None) == bot.NO_TOKEN
    assert await reply("nope") == bot.INVALID
    # The account is named, so a link someone else sent does not move a
    # Telegram to their account unnoticed.
    assert await reply(await _token(sessions, other_user["id"])) == (
        "Your Telegram is now connected to the TaskFlow account o***@example.com."
    )
    assert await reply(await _token(sessions, user["id"])) == (
        "Your Telegram is now connected to the TaskFlow account u***@example.com; "
        "it was disconnected from the account it had before."
    )


async def test_start_with_token_in_private_chat_links_and_answers(sessions, db_engine, user):
    token = await _token(sessions, user["id"])

    telegram = await feed(sessions, message_update(f"/start {token}"))

    assert [(m.chat_id, m.text) for m in telegram.sent()] == [
        (777, "Your Telegram is now connected to the TaskFlow account u***@example.com.")
    ]
    assert await _accounts(db_engine) == [(user["id"], 777, 777, "someone")]


async def test_start_outside_private_chat_ignored(sessions, db_engine, user):
    token = await _token(sessions, user["id"])

    telegram = await feed(sessions, message_update(f"/start {token}", chat_type="group"))

    assert telegram.sent() == []
    assert await _accounts(db_engine) == []
    # The token was not used up: the user can still open it in a private chat.
    assert await _link(sessions, token) == LinkResult.LINKED
