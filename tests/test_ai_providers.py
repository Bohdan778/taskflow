"""The users' own AI provider keys (#33, BYOK): saving, replacing and
removing one, through the API. The key is checked with the provider first,
stored encrypted, and never goes back to the client or into a log."""

import logging

import pytest
from sqlalchemy import text

from app.core import encryption
from app.modules.ai import service
from app.modules.ai.providers import AIProviderName
from tests.anthropic_fake import GOOD_KEY, OTHER_GOOD_KEY, UNKNOWN_KEY

URL = "/api/v1/ai/providers"
ANTHROPIC = f"{URL}/anthropic"


async def _status(client, user) -> dict:
    r = await client.get(URL, headers=user["headers"])
    assert r.status_code == 200, r.text
    (anthropic,) = [p for p in r.json() if p["provider"] == "anthropic"]
    return anthropic


async def _save(client, user, key: str):
    return await client.put(ANTHROPIC, headers=user["headers"], json={"api_key": key})


async def _stored(db_engine) -> list[dict]:
    async with db_engine.connect() as conn:
        rows = await conn.execute(text("SELECT * FROM ai_provider_configs ORDER BY id"))
        return [dict(r._mapping) for r in rows]


async def test_no_key_at_first_and_unavailable_without_an_encryption_key(client, user):
    status = await _status(client, user)

    assert status == {
        "provider": "anthropic",
        "name": "Anthropic (Claude)",
        "available": False,
        "connected": False,
        "key_hint": None,
        "updated_at": None,
    }


async def test_without_an_encryption_key_a_key_is_not_saved(client, user, db_engine):
    r = await _save(client, user, GOOD_KEY)

    assert r.status_code == 503
    assert r.json()["error"]["code"] == "ai_keys_unavailable"
    assert await _stored(db_engine) == []


async def test_a_working_key_is_saved_encrypted_and_only_its_end_is_shown(
    client, user, anthropic_fake, db_engine
):
    r = await _save(client, user, GOOD_KEY)

    assert r.status_code == 200, r.text
    body = r.json()
    assert body["available"] is True
    assert body["connected"] is True
    assert body["key_hint"] == GOOD_KEY[-4:]
    assert body["updated_at"]
    assert GOOD_KEY not in r.text
    assert anthropic_fake.seen == [GOOD_KEY]
    assert await _status(client, user) == body
    (row,) = await _stored(db_engine)
    assert row["user_id"] == user["id"]
    assert row["provider"] == "anthropic"
    assert GOOD_KEY not in row["encrypted_api_key"]
    assert GOOD_KEY[-20:] not in row["encrypted_api_key"]


async def test_the_server_can_read_the_key_back_for_its_own_calls(
    client, user, anthropic_fake, db_engine
):
    await _save(client, user, f"  {GOOD_KEY}\n")  # pasted with spaces around

    async with db_engine.connect() as conn:
        from sqlalchemy.ext.asyncio import AsyncSession

        async with AsyncSession(bind=conn) as session:
            key = await service.get_api_key(session, user["id"], AIProviderName.ANTHROPIC)

    assert key == GOOD_KEY


async def test_a_key_copied_into_another_users_row_does_not_decrypt(
    client, user, other_user, anthropic_fake, db_engine
):
    await _save(client, user, GOOD_KEY)
    await _save(client, other_user, OTHER_GOOD_KEY)
    async with db_engine.begin() as conn:
        # Whoever can write the database gives other_user the first key.
        await conn.execute(
            text(
                "UPDATE ai_provider_configs SET encrypted_api_key = "
                "(SELECT encrypted_api_key FROM ai_provider_configs WHERE user_id = :u) "
                "WHERE user_id = :o"
            ),
            {"u": user["id"], "o": other_user["id"]},
        )

    from sqlalchemy.ext.asyncio import AsyncSession

    async with db_engine.connect() as conn, AsyncSession(bind=conn) as session:
        with pytest.raises(service.KeyUnreadable):
            await service.get_api_key(session, other_user["id"], AIProviderName.ANTHROPIC)


async def test_a_key_under_another_encryption_key_is_unreadable(
    client, user, anthropic_fake, db_engine, monkeypatch
):
    from cryptography.fernet import Fernet
    from sqlalchemy.ext.asyncio import AsyncSession

    from app.core.config import settings

    await _save(client, user, GOOD_KEY)
    monkeypatch.setattr(settings, "CREDENTIALS_ENCRYPTION_KEY", Fernet.generate_key().decode())

    async with db_engine.connect() as conn, AsyncSession(bind=conn) as session:
        with pytest.raises(service.KeyUnreadable):
            await service.get_api_key(session, user["id"], AIProviderName.ANTHROPIC)


async def test_a_key_the_provider_refuses_is_not_saved(client, user, anthropic_fake, db_engine):
    r = await _save(client, user, UNKNOWN_KEY)

    assert r.status_code == 400
    assert r.json()["error"]["code"] == "key_rejected"
    assert UNKNOWN_KEY not in r.text
    assert await _stored(db_engine) == []


async def test_a_key_without_permission_is_refused_too(client, user, anthropic_fake, db_engine):
    anthropic_fake.forbidden.add(GOOD_KEY)

    r = await _save(client, user, GOOD_KEY)

    assert r.status_code == 400
    assert r.json()["error"]["code"] == "key_rejected"
    assert await _stored(db_engine) == []


@pytest.mark.parametrize("key", ["hello", "sk-proj-" + "a" * 40, "sk-ant-short", GOOD_KEY + " x"])
async def test_text_that_is_no_anthropic_key_is_refused_without_asking_anthropic(
    client, user, anthropic_fake, db_engine, key
):
    r = await _save(client, user, key)

    assert r.status_code == 400
    assert r.json()["error"]["code"] == "invalid_key_format"
    assert anthropic_fake.seen == []
    assert await _stored(db_engine) == []


@pytest.mark.parametrize("status", [500, 529, 429])
async def test_when_anthropic_does_not_answer_nothing_changes(
    client, user, anthropic_fake, db_engine, status
):
    await _save(client, user, GOOD_KEY)
    anthropic_fake.broken = status

    r = await _save(client, user, OTHER_GOOD_KEY)

    assert r.status_code == 502
    assert r.json()["error"]["code"] == "provider_unavailable"
    (row,) = await _stored(db_engine)
    assert row["key_hint"] == GOOD_KEY[-4:]
    # Asked once, without waiting out its Retry-After to ask again.
    assert anthropic_fake.seen == [GOOD_KEY, OTHER_GOOD_KEY]


async def test_a_slow_anthropic_is_given_up_on_within_the_timeout(
    client, user, anthropic_fake, db_engine, monkeypatch
):
    import time

    from app.modules.ai import providers

    monkeypatch.setattr(providers, "VERIFY_TIMEOUT", 0.3)
    anthropic_fake.delay = 5

    started = time.monotonic()
    r = await _save(client, user, GOOD_KEY)

    assert time.monotonic() - started < 2
    assert r.status_code == 502
    assert r.json()["error"]["code"] == "provider_unavailable"
    assert await _stored(db_engine) == []


async def test_when_anthropic_cannot_be_reached_the_answer_is_502(client, user, monkeypatch):
    # no_real_anthropic points the provider at an address nobody answers at.
    from app.core.config import settings
    from tests.google_fake import KEY

    monkeypatch.setattr(settings, "CREDENTIALS_ENCRYPTION_KEY", KEY)

    r = await _save(client, user, GOOD_KEY)

    assert r.status_code == 502
    assert r.json()["error"]["code"] == "provider_unavailable"


async def test_replacing_the_key_keeps_one_row_with_the_new_key(
    client, user, anthropic_fake, db_engine
):
    first = (await _save(client, user, GOOD_KEY)).json()

    r = await _save(client, user, OTHER_GOOD_KEY)

    assert r.status_code == 200, r.text
    assert r.json()["key_hint"] == OTHER_GOOD_KEY[-4:]
    assert r.json()["updated_at"] >= first["updated_at"]
    (row,) = await _stored(db_engine)
    assert row["key_hint"] == OTHER_GOOD_KEY[-4:]
    assert encryption.decrypt(row["encrypted_api_key"]).endswith(OTHER_GOOD_KEY)


async def test_removing_the_key_deletes_it(client, user, anthropic_fake, db_engine):
    await _save(client, user, GOOD_KEY)

    r = await client.delete(ANTHROPIC, headers=user["headers"])

    assert r.status_code == 204
    assert await _stored(db_engine) == []
    status = await _status(client, user)
    assert status["connected"] is False
    assert status["key_hint"] is None
    # Again, with nothing to remove.
    assert (await client.delete(ANTHROPIC, headers=user["headers"])).status_code == 204


async def test_users_see_and_remove_only_their_own_key(
    client, user, other_user, anthropic_fake, db_engine
):
    await _save(client, user, GOOD_KEY)

    assert (await _status(client, other_user))["connected"] is False
    assert (await client.delete(ANTHROPIC, headers=other_user["headers"])).status_code == 204
    assert (await _status(client, user))["connected"] is True
    assert len(await _stored(db_engine)) == 1


async def test_deleting_the_account_deletes_the_key(client, user, anthropic_fake, db_engine):
    await _save(client, user, GOOD_KEY)

    async with db_engine.begin() as conn:
        await conn.execute(text("DELETE FROM users WHERE id = :u"), {"u": user["id"]})

    assert await _stored(db_engine) == []


async def test_an_unknown_provider_is_refused(client, user, anthropic_fake):
    r = await client.put(f"{URL}/openai", headers=user["headers"], json={"api_key": GOOD_KEY})

    assert r.status_code == 422
    assert GOOD_KEY not in r.text


async def test_a_too_long_key_is_refused_without_showing_it(client, user, anthropic_fake):
    key = GOOD_KEY + "x" * 600

    r = await _save(client, user, key)

    assert r.status_code == 422
    assert key not in r.text
    assert anthropic_fake.seen == []


async def test_only_a_logged_in_user_can_save_or_list(client, anthropic_fake):
    assert (await client.get(URL)).status_code == 401
    assert (await client.put(ANTHROPIC, json={"api_key": GOOD_KEY})).status_code == 401
    assert (await client.delete(ANTHROPIC)).status_code == 401
    assert anthropic_fake.seen == []


async def test_a_session_ended_while_the_key_was_checked_saves_nothing(
    client, user, anthropic_fake, db_engine, monkeypatch
):
    from app.modules.ai import providers

    real = providers.PROVIDERS[AIProviderName.ANTHROPIC].verify_key

    async def verify_then_log_out_everywhere(api_key: str) -> None:
        await real(api_key)
        async with db_engine.begin() as conn:
            await conn.execute(
                text("UPDATE users SET token_version = token_version + 1 WHERE id = :u"),
                {"u": user["id"]},
            )

    monkeypatch.setattr(
        providers.PROVIDERS[AIProviderName.ANTHROPIC], "verify_key", verify_then_log_out_everywhere
    )

    r = await _save(client, user, GOOD_KEY)

    assert r.status_code == 401
    assert await _stored(db_engine) == []


async def test_saving_keys_is_rate_limited_per_user(
    client, user, other_user, anthropic_fake, monkeypatch
):
    from app.core.config import settings

    monkeypatch.setattr(settings, "RATE_LIMIT_ENABLED", True)
    monkeypatch.setattr(settings, "RATE_LIMIT_AI_KEY_PER_USER", 2)

    assert (await _save(client, user, UNKNOWN_KEY)).status_code == 400
    assert (await _save(client, user, UNKNOWN_KEY)).status_code == 400
    r = await _save(client, user, GOOD_KEY)

    assert r.status_code == 429
    assert "Retry-After" in r.headers
    assert len(anthropic_fake.seen) == 2
    assert (await _save(client, other_user, GOOD_KEY)).status_code == 200


async def test_the_key_is_in_no_log(client, user, anthropic_fake, caplog):
    caplog.set_level(logging.DEBUG)

    await _save(client, user, GOOD_KEY)
    await _save(client, user, UNKNOWN_KEY)
    anthropic_fake.broken = 500
    await _save(client, user, OTHER_GOOD_KEY)

    logged = "\n".join(r.getMessage() + repr(r.args) + repr(r.__dict__) for r in caplog.records)
    for key in (GOOD_KEY, UNKNOWN_KEY, OTHER_GOOD_KEY):
        assert key not in logged
        assert key[20:60] not in logged


async def test_logging_out_everywhere_forgets_the_key(client, user, anthropic_fake, db_engine):
    # A stolen token could have saved the thief's own key (#313).
    await _save(client, user, GOOD_KEY)

    r = await client.post("/api/v1/auth/logout-all", headers=user["headers"])

    assert r.status_code == 204, r.text
    assert await _stored(db_engine) == []


async def test_a_password_change_forgets_the_key(client, user, anthropic_fake, db_engine):
    await _save(client, user, GOOD_KEY)

    r = await client.post(
        "/api/v1/auth/change-password",
        headers=user["headers"],
        json={"current_password": user["password"], "new_password": "quiet-harbor-91-lamp"},
    )

    assert r.status_code in (200, 204), r.text
    assert await _stored(db_engine) == []
