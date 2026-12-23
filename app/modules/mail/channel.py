"""The worker's channel for email notifications (#208): looks the user up at
sending time, makes the link's token and sends the email (sender.send).

An email that no longer says anything true fails unsent, as a reminder does
(app/modules/notifications/channels.py): the confirmation of an address
confirmed meanwhile, a reset link for an address that is not confirmed."""

from collections.abc import Awaitable, Callable
from email.message import EmailMessage

from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.core.config import settings
from app.modules.mail import messages
from app.modules.mail import service as mail_service
from app.modules.mail.messages import MailKind
from app.modules.notifications.channels import NotWorthSending
from app.modules.notifications.models import Notification
from app.modules.users.models import User

Sender = Callable[[EmailMessage], Awaitable[None]]


class MailNotConfigured(NotWorthSending):
    """SMTP_HOST is not set: nothing is sent, and trying again will not help."""


class MailOutdated(NotWorthSending):
    """What the email would say is no longer true: not sent, not retried."""


_MAIL_TYPES = frozenset(kind.value for kind in MailKind)


def is_mail(notification: Notification) -> bool:
    return notification.type in _MAIL_TYPES


def mail_channel(
    sessions: async_sessionmaker[AsyncSession], sender: Sender
) -> Callable[[Notification], Awaitable[None]]:
    async def send_mail(notification: Notification) -> None:
        if not settings.mail_enabled:
            raise MailNotConfigured(f"notification {notification.id}: SMTP_HOST is not set")
        kind = MailKind(notification.type)
        # A session of its own, committed before the email goes out: the
        # token must be there when the link is opened, and no transaction
        # stays open while the mail server answers.
        async with sessions() as session:
            user = await session.get(User, notification.user_id)
            if user is None:
                raise MailOutdated(f"notification {notification.id}: the user is gone")
            verified = user.email_verified_at is not None
            if kind is MailKind.VERIFY_EMAIL and verified:
                raise MailOutdated(f"notification {notification.id}: already confirmed")
            if kind is not MailKind.VERIFY_EMAIL and not verified:
                # An address nobody confirmed may be a stranger's.
                raise MailOutdated(f"notification {notification.id}: address not confirmed")
            purpose = mail_service.PURPOSE_OF.get(kind)
            token = None
            if purpose is not None:
                token = await mail_service.issue_token(session, user, purpose)
            to = user.email
            await session.commit()
        await sender(messages.build(kind, to, token))

    return send_mail
