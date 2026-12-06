"""Where a notification goes. For now only the log: Telegram comes with
#30-#32 and replaces `send`.

A channel raises TransientDeliveryError only when the message surely did not
go out (a refused connection, Telegram's 429): only then is it tried again.
Any other exception, a timeout included, may come after the message went
out, so the notification fails and is not repeated."""

import logging

from app.modules.notifications.models import Notification

logger = logging.getLogger(__name__)


class TransientDeliveryError(Exception):
    """Not delivered, and safe to try again later."""


async def send(notification: Notification) -> None:
    # Not the payload: it carries the user's content (task titles and the
    # like), which stays in the table and out of the logs.
    logger.info(
        "notification %s for user %s: %s",
        notification.id,
        notification.user_id,
        notification.type,
    )
