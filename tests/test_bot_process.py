"""The bot process (#175): one process polls a bot token. Telegram gives each
update to one poller only, so a second process for the same token would
quietly take part of the users' messages; it stops instead, before it
asks Telegram anything."""

import asyncio

import pytest
from aiogram.methods import (
    GetMe,
    GetUpdates,
    SetChatMenuButton,
    SetMyCommands,
    SetMyDescription,
    SetMyShortDescription,
)
from sqlalchemy import text
from sqlalchemy.ext.asyncio import create_async_engine

import app.bot as bot_process
from app.core.config import settings
from app.modules.telegram import service
from tests.conftest import TEST_DATABASE_URL
from tests.telegram_fake import FakeTelegram

BOT_ID = 42


async def test_one_process_holds_the_polling_lock(db_engine):
    async with db_engine.connect() as first, db_engine.connect() as second:
        assert await service.try_lock_polling(first, BOT_ID) is True
        assert await service.try_lock_polling(second, BOT_ID) is False
        # Another bot is another lock.
        assert await service.try_lock_polling(second, BOT_ID + 1) is True


async def test_the_lock_is_free_once_its_process_is_gone(db_engine):
    async with db_engine.connect() as first:
        assert await service.try_lock_polling(first, BOT_ID) is True
    async with db_engine.connect() as second:
        assert await service.try_lock_polling(second, BOT_ID) is True


async def test_the_lock_does_not_leave_a_transaction_open(db_engine):
    """It lasts as long as the connection, not a transaction: one left open
    for the whole life of the bot would hold back vacuum."""
    async with db_engine.connect() as connection:
        await service.try_lock_polling(connection, BOT_ID)
        assert not connection.in_transaction()


async def test_a_second_bot_process_stops_before_asking_telegram(db_engine, monkeypatch):
    telegram = FakeTelegram()
    monkeypatch.setattr(settings, "TELEGRAM_BOT_TOKEN", f"{BOT_ID}:test-token")
    monkeypatch.setattr(settings, "TELEGRAM_BOT_USERNAME", "taskflow_test_bot")
    monkeypatch.setattr(bot_process, "create_bot_session", lambda **_: telegram)
    monkeypatch.setattr(
        bot_process, "make_engine", lambda **_: create_async_engine(TEST_DATABASE_URL)
    )

    async with db_engine.connect() as running:
        assert await service.try_lock_polling(running, BOT_ID) is True
        # A bot that does start polls forever: the timeout fails the test.
        # asyncio.timeout, not wait_for: on Python 3.11 wait_for runs main()
        # in a task of its own, and a SystemExit there skips pytest.raises.
        with pytest.raises(SystemExit) as stopped:
            async with asyncio.timeout(10):
                await bot_process.main()

    assert "already running" in str(stopped.value.code)
    assert telegram.calls == []


async def test_the_first_update_finds_a_database_connection_open(db_engine, monkeypatch):
    """The lock keeps one connection for itself, so without another the first
    command would wait for a new one, about a second on a hosted database (#397)."""
    engine = create_async_engine(TEST_DATABASE_URL)
    idle_at_first_poll: list[int] = []

    class Telegram(FakeTelegram):
        async def make_request(self, bot, method, timeout=None):  # type: ignore[no-untyped-def]
            if isinstance(method, GetUpdates):
                idle_at_first_poll.append(engine.pool.checkedin())  # type: ignore[attr-defined]
                raise asyncio.CancelledError
            return await super().make_request(bot, method, timeout)

    monkeypatch.setattr(settings, "TELEGRAM_BOT_TOKEN", f"{BOT_ID}:test-token")
    monkeypatch.setattr(settings, "TELEGRAM_BOT_USERNAME", "taskflow_test_bot")
    monkeypatch.setattr(bot_process, "create_bot_session", lambda **_: Telegram())
    monkeypatch.setattr(bot_process, "make_engine", lambda **_: engine)

    async with asyncio.timeout(10):
        with pytest.raises(asyncio.CancelledError):
            await bot_process.main()

    assert idle_at_first_poll == [1]


async def test_a_running_bot_publishes_its_profile_and_stops_when_its_lock_is_gone(
    db_engine, monkeypatch
):
    """A bot that took the lock sets its menu, description and menu button and polls. If
    the database connection holding the lock goes (a Postgres restart), the
    lock went with it and a second process could start: the bot stops, and
    its restart policy brings it back to take the lock again."""
    telegram = FakeTelegram()
    monkeypatch.setattr(settings, "TELEGRAM_BOT_TOKEN", f"{BOT_ID}:test-token")
    monkeypatch.setattr(settings, "TELEGRAM_BOT_USERNAME", "taskflow_test_bot")
    monkeypatch.setattr(bot_process, "create_bot_session", lambda **_: telegram)
    monkeypatch.setattr(
        bot_process, "make_engine", lambda **_: create_async_engine(TEST_DATABASE_URL)
    )
    monkeypatch.setattr(bot_process, "LOCK_CHECK_SECONDS", 0.1)

    async def end_the_lock_session() -> None:
        async with db_engine.connect() as admin:
            pid = None
            while pid is None:
                await asyncio.sleep(0.05)
                pid = await admin.scalar(
                    text(
                        "SELECT pid FROM pg_locks WHERE locktype = 'advisory' "
                        f"AND classid = {service.BOT_POLLING_LOCK}"
                    )
                )
                await admin.commit()
            await admin.execute(text("SELECT pg_terminate_backend(:pid)"), {"pid": pid})

    ending = asyncio.create_task(end_the_lock_session())
    with pytest.raises(SystemExit) as stopped:
        async with asyncio.timeout(15):
            await bot_process.main()
    await ending

    assert "lost" in str(stopped.value.code)
    # Polling asks GetMe, then GetUpdates; before it, the profile is set.
    published = [type(c) for c in telegram.calls if not isinstance(c, GetMe | GetUpdates)]
    assert published == [
        SetMyCommands,
        SetMyDescription,
        SetMyShortDescription,
        SetChatMenuButton,
    ]
    assert any(isinstance(c, GetUpdates) for c in telegram.calls)
