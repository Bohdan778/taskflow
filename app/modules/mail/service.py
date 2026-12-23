"""Emails of #208 and the tokens in their links. Nothing here commits: the
caller commits.

An email is a notification (app/modules/notifications) of a type of its own
(messages.MailKind): stored in the request's transaction, sent by the worker
with the notifications' retries, so a mail server that is down breaks no
registration and the email goes out once it is back. Its payload is empty:
the worker makes the link's token when it sends the email (issue_token), so
the raw token is never stored anywhere, and a retried email gets a fresh one
that replaces the token of the attempt before.

A token is used up atomically: the DELETE ... RETURNING that takes it, or
the row lock of find_reset_token, lets only one request through."""

import hashlib
import secrets
from datetime import UTC, datetime, timedelta

from sqlalchemy import delete, func, select, update
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.modules.mail.messages import MailKind
from app.modules.mail.models import EmailToken, EmailTokenPurpose
from app.modules.notifications import service as notifications
from app.modules.users.models import User

# 32 random bytes, 43 characters in the link.
_TOKEN_BYTES = 32
# How long after it was asked for an email is still worth sending: a reset
# link that comes hours late only confuses, and the person has asked again.
_SEND_WITHIN = {
    MailKind.VERIFY_EMAIL: timedelta(days=1),
    MailKind.RESET_PASSWORD: timedelta(hours=1),
    MailKind.PASSWORD_CHANGED: timedelta(days=1),
    MailKind.GOOGLE_LINKED: timedelta(days=1),
    MailKind.PASSWORD_SET: timedelta(days=1),
    MailKind.PASSKEY_ADDED: timedelta(days=1),
    MailKind.TELEGRAM_LINKED: timedelta(days=1),
    MailKind.TWO_FACTOR_ENABLED: timedelta(days=1),
    MailKind.TWO_FACTOR_DISABLED: timedelta(days=1),
    MailKind.BACKUP_CODE_USED: timedelta(days=1),
}
PURPOSE_OF = {
    MailKind.VERIFY_EMAIL: EmailTokenPurpose.VERIFY_EMAIL,
    MailKind.RESET_PASSWORD: EmailTokenPurpose.RESET_PASSWORD,
}


def _hash(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def token_lifetime(purpose: EmailTokenPurpose) -> timedelta:
    if purpose is EmailTokenPurpose.VERIFY_EMAIL:
        return timedelta(hours=settings.EMAIL_VERIFY_TOKEN_TTL_HOURS)
    return timedelta(minutes=settings.PASSWORD_RESET_TOKEN_TTL_MINUTES)


async def queue(session: AsyncSession, user_id: int, kind: MailKind) -> None:
    """Store an email of this kind to the user, sent by the worker within
    its dispatch interval. Each call is an email of its own (a random
    dedup_key): the rate limits of the routes decide how many. Without
    SMTP_HOST nothing is stored: it could never go out, and a user
    registered meanwhile asks for the confirmation again once it can."""
    if not settings.mail_enabled:
        return
    now = datetime.now(UTC)
    await notifications.create_notification(
        session,
        user_id=user_id,
        type=kind.value,
        dedup_key=f"{kind.value}:{secrets.token_hex(8)}",
        scheduled_at=now,
        payload={"expires_at": (now + _SEND_WITHIN[kind]).isoformat()},
    )


async def issue_token(session: AsyncSession, user: User, purpose: EmailTokenPurpose) -> str:
    """A new token for the user's current address; the user's earlier token
    of this purpose stops working. Commit before the email goes out, or a
    quick click finds no token."""
    token = secrets.token_urlsafe(_TOKEN_BYTES)
    # One statement, not DELETE then INSERT: two emails of the same kind
    # sent at once would otherwise both insert and one break the index.
    values = {
        "token_hash": _hash(token),
        "email": user.email,
        "expires_at": func.now() + token_lifetime(purpose),
        "created_at": func.now(),
    }
    await session.execute(
        insert(EmailToken)
        .values(user_id=user.id, purpose=purpose, **values)
        .on_conflict_do_update(index_elements=[EmailToken.user_id, EmailToken.purpose], set_=values)
    )
    return token


async def verify_email(session: AsyncSession, token: str) -> bool:
    """Confirm the address the token was sent to, using the token up.
    False for a token that is wrong, used, replaced or expired, or that was
    sent to an address the user no longer has. Confirming again keeps the
    first moment."""
    row = (
        await session.execute(
            delete(EmailToken)
            .where(
                EmailToken.token_hash == _hash(token),
                EmailToken.purpose == EmailTokenPurpose.VERIFY_EMAIL,
                EmailToken.expires_at > func.now(),
            )
            .returning(EmailToken.user_id, EmailToken.email)
        )
    ).one_or_none()
    if row is None:
        return False
    verified = await session.scalar(
        update(User)
        .where(User.id == row.user_id, func.lower(User.email) == row.email.lower())
        .values(email_verified_at=func.coalesce(User.email_verified_at, func.now()))
        .returning(User.id)
        .execution_options(synchronize_session=False)
    )
    return verified is not None


async def find_reset_token(session: AsyncSession, token: str) -> User | None:
    """The user a valid reset token belongs to, with the token's row locked
    until the transaction ends: a second request with the same token waits,
    then finds it gone. None for a token that is wrong, used, replaced or
    expired, or that was sent to an address the user no longer has."""
    row = (
        await session.execute(
            select(EmailToken.user_id, EmailToken.email)
            .where(
                EmailToken.token_hash == _hash(token),
                EmailToken.purpose == EmailTokenPurpose.RESET_PASSWORD,
                EmailToken.expires_at > func.now(),
            )
            .with_for_update()
        )
    ).one_or_none()
    if row is None:
        return None
    user = await session.get(User, row.user_id, populate_existing=True)
    if user is None or user.email.lower() != row.email.lower():
        return None
    return user


async def forget_reset_tokens(session: AsyncSession, user_id: int) -> None:
    """After any password change: an older reset link must not undo it."""
    await session.execute(
        delete(EmailToken).where(
            EmailToken.user_id == user_id,
            EmailToken.purpose == EmailTokenPurpose.RESET_PASSWORD,
        )
    )
