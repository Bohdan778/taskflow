"""The Telegram bot process (#30): long polling, one process.

    python -m app.bot

Needs TELEGRAM_BOT_TOKEN and TELEGRAM_BOT_USERNAME (app/core/config.py).
Long polling asks Telegram for updates, so the bot needs no public URL;
webhooks can replace it behind the production proxy (#41). Run one bot
process per token: Telegram gives each update to one poller, so a second
one would quietly take part of the messages. A second process on the same
database stops at start (an advisory lock, #175); one on another database
cannot see it, so each environment has a bot of its own.

The handlers are in app/modules/telegram/bot.py; the business rules in the
telegram service."""

import asyncio
import logging
import sys

from aiogram import Bot, Dispatcher
from sqlalchemy.ext.asyncio import AsyncConnection, async_sessionmaker

from app.core.config import settings
from app.core.database import make_engine
from app.core.log_config import configure_logging
from app.modules.telegram import service as telegram_service
from app.modules.telegram.bot import (
    create_dispatcher,
    publish_commands,
    publish_description,
    publish_menu_button,
)
from app.modules.telegram.network import create_bot_session

logger = logging.getLogger(__name__)

# How often a running bot checks that it still holds its polling lock.
LOCK_CHECK_SECONDS = 30.0


async def _watch_lock(lock: AsyncConnection, dispatcher: Dispatcher, lost: asyncio.Event) -> None:
    """Stop polling once `lock` no longer holds the polling lock: a Postgres
    restart or a dropped connection ends the session and its lock, and a
    second process could then start and split the messages."""
    while True:
        await asyncio.sleep(LOCK_CHECK_SECONDS)
        try:
            held = await telegram_service.holds_polling_lock(lock)
        except Exception:
            logger.exception("The database connection holding the bot's lock is gone")
            held = False
        if not held:
            lost.set()
            await dispatcher.stop_polling()
            return


async def main() -> None:
    if not settings.telegram_enabled:
        sys.exit(
            "The Telegram bot needs TELEGRAM_BOT_TOKEN and TELEGRAM_BOT_USERNAME "
            "in .env (see .env.example)."
        )
    assert settings.TELEGRAM_BOT_TOKEN is not None
    engine = make_engine(pool_pre_ping=True)
    bot = Bot(
        token=settings.TELEGRAM_BOT_TOKEN,
        session=create_bot_session(force_ipv4=settings.TELEGRAM_FORCE_IPV4),
    )
    try:
        # Held while this process runs: a second one for the token stops here.
        async with engine.connect() as lock:
            if not await telegram_service.try_lock_polling(lock, bot.id):
                sys.exit(
                    f"A bot process for @{settings.TELEGRAM_BOT_USERNAME} is already running "
                    "on this database. Run one process per bot token."
                )
            # `lock` keeps its connection, so open one more for the first
            # update: on a hosted database that takes about a second (#397).
            async with engine.connect():
                pass
            dispatcher = create_dispatcher(async_sessionmaker(engine, expire_on_commit=False))
            # The / menu, the texts about the bot and the button that opens the
            # site; a failure is logged, not fatal.
            await publish_commands(bot)
            await publish_description(bot)
            await publish_menu_button(bot)
            lost = asyncio.Event()
            watcher = asyncio.create_task(_watch_lock(lock, dispatcher, lost))
            try:
                await dispatcher.start_polling(bot)
            finally:
                watcher.cancel()
            if lost.is_set():
                sys.exit(
                    "The bot lost its lock with the database connection that held it, "
                    "so it stopped; its restart takes the lock again."
                )
    finally:
        await bot.session.close()
        await engine.dispose()


if __name__ == "__main__":
    configure_logging()  # LOG_FORMAT and LOG_LEVEL, like the API (#230)
    asyncio.run(main())
