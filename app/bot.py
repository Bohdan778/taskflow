"""The Telegram bot process (#30): long polling, one process.

    python -m app.bot

Needs TELEGRAM_BOT_TOKEN and TELEGRAM_BOT_USERNAME (app/core/config.py).
Long polling asks Telegram for updates, so the bot needs no public URL;
webhooks can replace it behind the production proxy (#41). Run one bot
process per token: Telegram gives each update to one poller and refuses a
second one with a conflict.

The handlers are in app/modules/telegram/bot.py; the business rules in the
telegram service."""

import asyncio
import logging
import sys

from aiogram import Bot
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app.core.config import settings
from app.modules.telegram.bot import create_dispatcher, publish_commands
from app.modules.telegram.network import create_bot_session


async def main() -> None:
    if not settings.telegram_enabled:
        sys.exit(
            "The Telegram bot needs TELEGRAM_BOT_TOKEN and TELEGRAM_BOT_USERNAME "
            "in .env (see .env.example)."
        )
    assert settings.TELEGRAM_BOT_TOKEN is not None
    engine = create_async_engine(settings.DATABASE_URL, pool_pre_ping=True)
    bot = Bot(
        token=settings.TELEGRAM_BOT_TOKEN,
        session=create_bot_session(force_ipv4=settings.TELEGRAM_FORCE_IPV4),
    )
    try:
        dispatcher = create_dispatcher(async_sessionmaker(engine, expire_on_commit=False))
        await publish_commands(bot)  # the / menu; a failure is logged, not fatal
        await dispatcher.start_polling(bot)
    finally:
        await bot.session.close()
        await engine.dispose()


if __name__ == "__main__":
    logging.basicConfig(level=logging.INFO)
    asyncio.run(main())
