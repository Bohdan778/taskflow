"""Telegram account linking (#30): one-time tokens, /start <token>, the API."""

from sqlalchemy import text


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
