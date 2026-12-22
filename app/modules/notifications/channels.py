"""Where a notification goes: the Telegram chat linked to its user (#32), or
the log while no bot is configured (app/worker.py picks one).

A channel raises TransientDeliveryError only when the message surely did not
go out (a refused connection, Telegram's 429): only then is it tried again.
Any other exception, a timeout included, may come after the message went
out, so the notification fails and is not repeated."""

import logging
from collections.abc import Awaitable, Callable
from datetime import UTC, datetime, timedelta

from aiogram import Bot
from aiogram.exceptions import TelegramNetworkError, TelegramRetryAfter
from aiohttp import ClientConnectorError
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.modules.notifications.models import Notification
from app.modules.telegram import bot as telegram_bot
from app.modules.telegram import service as telegram_service

logger = logging.getLogger(__name__)


class TransientDeliveryError(Exception):
    """Not delivered, and safe to try again later: not before retry_after,
    when the other side said how long to wait."""

    def __init__(self, message: str, retry_after: timedelta | None = None):
        super().__init__(message)
        self.retry_after = retry_after


class NotWorthSending(Exception):
    """What the notification says is no longer true, or it has nowhere to
    go, as expected now and then (#208): it fails unsent, not retried, and
    the log says so in a line, not an error with a traceback."""


class RecipientNotLinked(Exception):
    """The user has no Telegram account linked now; trying again will not help."""


class ReminderOutdated(Exception):
    """What the reminder is about changed since it was stored (the task was
    closed or deleted, the deadline or start moved): not sent, not retried."""


# Whether a notification still says something true, checked at sending time:
# reminders.service.still_current, passed in by the worker (that module
# imports notifications.service, which imports this one).
IsCurrent = Callable[[AsyncSession, Notification], Awaitable[bool]]


async def send(notification: Notification) -> None:
    # Not the payload: it carries the user's content (task titles and the
    # like), which stays in the table and out of the logs.
    logger.info(
        "notification %s for user %s: %s",
        notification.id,
        notification.user_id,
        notification.type,
    )


def telegram_channel(
    sessions: async_sessionmaker[AsyncSession], bot: Bot, *, is_current: IsCurrent
) -> Callable[[Notification], Awaitable[None]]:
    """Sends payload["text"] to the chat of the user's linked Telegram account,
    looked up at sending time: an account unlinked since the notification
    was made gets nothing, and the notification fails with RecipientNotLinked.
    The text is sent as payload["parse_mode"] says: HTML since #200, plain
    text for a notification stored before, which has none."""

    async def send_telegram(notification: Notification) -> None:
        # A session of its own, closed before the request: no transaction
        # stays open while Telegram answers.
        async with sessions() as session:
            account = await telegram_service.get_account(session, notification.user_id)
            current = await is_current(session, notification)
        if not current:
            # A snoozed reminder waits up to an hour (#202): long enough for
            # the task or event to change.
            raise ReminderOutdated(f"notification {notification.id} is out of date")
        if account is None:
            raise RecipientNotLinked(f"user {notification.user_id} has no Telegram linked")
        text = notification.payload.get("text") or notification.type
        try:
            await bot.send_message(
                account.chat_id,
                text,
                parse_mode=notification.payload.get("parse_mode"),
                reply_markup=telegram_bot.reminder_markup(
                    notification.type, notification.payload, datetime.now(UTC)
                ),
            )
        except TelegramRetryAfter as e:
            # Telegram refused it before sending: flood control.
            raise TransientDeliveryError(str(e), timedelta(seconds=e.retry_after)) from e
        except TelegramNetworkError as e:
            # No connection was made (DNS, refused, TLS): the request never
            # left. A timeout or a dropped connection may come after it did.
            if isinstance(e.original, ClientConnectorError):
                raise TransientDeliveryError(str(e)) from None  # .original holds the token
            raise

    return send_telegram
