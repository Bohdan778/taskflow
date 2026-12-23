"""Sends the bot's question about a login (#391) from the API itself. The
queue of notifications waits up to 15 s, and here someone sits at the login
page, who must hear at once when Telegram does not take the message."""

import asyncio
import logging
from typing import TYPE_CHECKING

from aiogram.exceptions import TelegramAPIError

from app.modules.telegram.bot import HTML, login_request_reply
from app.modules.telegram.network import make_bot

if TYPE_CHECKING:  # mfa.service leads to telegram.bot through the emails
    from app.modules.mfa.service import TelegramRequest

logger = logging.getLogger(__name__)

SEND_TIMEOUT: float = 10  # seconds


class TelegramUnavailable(Exception):
    """Telegram did not take the message: it is down or slow, or the user
    blocked the bot."""


async def send_login_request(request: "TelegramRequest") -> None:
    """Raises TelegramUnavailable. Not tried again: the user has their codes."""
    reply = login_request_reply(request.id, request.choices)
    bot = make_bot()
    try:
        async with asyncio.timeout(SEND_TIMEOUT):
            await bot.send_message(
                request.chat_id, reply.text, parse_mode=HTML, reply_markup=reply.markup
            )
    except (TelegramAPIError, TimeoutError) as e:
        # The class only: the error's text can hold the bot token.
        logger.warning("Telegram did not take a login request: %s", type(e).__name__)
        raise TelegramUnavailable from None
    finally:
        await bot.session.close()
