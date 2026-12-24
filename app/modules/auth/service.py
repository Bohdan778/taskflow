"""Registration, login (by password, or from the Telegram Mini App),
password changes, logging out on one device and logging out everywhere,
confirming the email and resetting a forgotten password (#208). Nothing
here commits: the caller commits.

Ending every session (a password change, logging out everywhere) also takes
away what a stolen token could have set up beforehand (#313): the linked
Telegram, a Telegram link not yet finished, the connected Google Calendar,
whose sync would send the user's schedule to whoever connected it, and the
Google account that signs in, if the user has a password (#209), and the
passkeys, if a password or Google sign-in is left (#211).
After committing, the caller gives up the Google access (give_up_google).

EmailTaken is the users module's exception and WeakPassword that of the
password rules (#207), re-exported so that the auth router depends on this
service only."""

import logging
from datetime import UTC, datetime, timedelta

from sqlalchemy import delete, exists, select, update
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.core.security import (
    TokenClaims,
    create_access_token,
    hash_password,
    needs_rehash,
    verify_password,
    verify_password_of_nobody,
)
from app.modules.ai import service as ai_service
from app.modules.auth import passwords
from app.modules.auth.models import RevokedToken
from app.modules.google_login import service as google_login
from app.modules.integrations import service as integrations_service
from app.modules.integrations.service import GoogleAccess
from app.modules.mail import service as mail_service
from app.modules.mail.messages import MailKind
from app.modules.mfa import service as mfa
from app.modules.passkeys import service as passkeys
from app.modules.telegram import service as telegram_service
from app.modules.users import service as user_service
from app.modules.users.models import User

EmailTaken = user_service.EmailTaken
InvalidInitData = telegram_service.InvalidInitData
WeakPassword = passwords.WeakPassword
# A login that waits for its second step (#210): the token of POST
# /auth/mfa/verify, instead of an access token.
MfaPending = mfa.Pending

logger = logging.getLogger(__name__)


class InvalidCredentials(ValueError):
    """No user with this email, or a wrong password (deliberately the same)."""


class TelegramNotLinked(ValueError):
    """Signed initData, of a Telegram account no user has linked."""


class WrongPassword(ValueError):
    """The current password given for a change is not the user's."""


class NoPassword(ValueError):
    """The user signs in with Google only (#209): there is no password to
    change; set one instead."""


class HasPassword(ValueError):
    """The user has a password already: change it instead of setting one."""


class InvalidToken(ValueError):
    """The token of an email's link is wrong, used, replaced or expired."""


# Another request ended the user's sessions after this one's token was
# checked: the token no longer authenticates, so nothing is changed.
SessionEnded = user_service.SessionEnded


async def register(session: AsyncSession, email: str, password: str) -> User:
    """Add a user with a hashed password and default settings, and queue the
    email that confirms the address (#208). Raises WeakPassword (#207), or
    EmailTaken."""
    await passwords.check_new(password, email)
    user = await user_service.register_user(session, email, await hash_password(password))
    await mail_service.queue(session, user.id, MailKind.VERIFY_EMAIL)
    return user


async def resend_verification(session: AsyncSession, user: User) -> None:
    """Queue the confirmation email again, unless the address is confirmed
    (#208). The newest email's link replaces the older ones."""
    if user.email_verified_at is None:
        await mail_service.queue(session, user.id, MailKind.VERIFY_EMAIL)


async def verify_email(session: AsyncSession, token: str) -> None:
    """Confirm the address the token was sent to (#208). Raises InvalidToken."""
    if not await mail_service.verify_email(session, token):
        raise InvalidToken


async def request_password_reset(session: AsyncSession, email: str) -> None:
    """Queue a reset link for the account with this email, if there is one
    and its address is confirmed (#208): an address nobody confirmed may be
    a stranger's, who would get the account. The caller answers the same
    either way, so the answer does not tell who is registered."""
    user = await user_service.get_by_email(session, email)
    if user is not None and user.email_verified_at is not None:
        await mail_service.queue(session, user.id, MailKind.RESET_PASSWORD)


async def reset_password(
    session: AsyncSession, token: str, new: str
) -> tuple[int, GoogleAccess | None]:
    """Set a new password from a reset link (#208), using the token up, and
    end every session of the user as a password change does (#237, #313):
    whoever reset it may be the owner taking the account back. Queues the
    "password changed" email. Returns the user's id and the Google access to
    give up after committing. Raises InvalidToken, or WeakPassword (#207:
    the rules of registration; the token then stays, so the user can try
    another)."""
    user = await mail_service.find_reset_token(session, token)
    if user is None:
        raise InvalidToken
    await passwords.check_new(new, user.email)
    # Not from the version some request authenticated with, as in a change:
    # whatever sessions there are now, they all end.
    await session.execute(
        update(User)
        .where(User.id == user.id)
        .values(token_version=User.token_version + 1, password_hash=await hash_password(new))
        .execution_options(synchronize_session=False)
    )
    await mail_service.forget_reset_tokens(session, user.id)
    await mail_service.queue(session, user.id, MailKind.PASSWORD_CHANGED)
    return user.id, await _disconnect(session, user.id)


async def login(session: AsyncSession, email: str, password: str) -> str | MfaPending:
    """An access token for the user, or, when the user turned two-step login
    on (#210), a pending login that a code finishes. Raises
    InvalidCredentials."""
    user = await user_service.get_by_email(session, email)
    if user is None or user.password_hash is None:
        # As long as a wrong password takes, so the time does not tell (#254),
        # nor whether the account signs in with Google only (#209).
        await verify_password_of_nobody(password)
        raise InvalidCredentials
    if not await verify_password(user.password_hash, password):
        raise InvalidCredentials
    if needs_rehash(user.password_hash):
        await _rehash(session, user, password)
    if await mfa.is_enabled(session, user.id):
        return await mfa.start_login(session, user, by_password=True)
    return create_access_token(user.id, user.token_version)


async def telegram_login(session: AsyncSession, init_data: str) -> str | MfaPending:
    """An access token for the user whose Telegram opened the Mini App
    (#204), or a pending login when the user turned two-step login on
    (#210): the Telegram account alone is one factor, as the password is.
    Raises InvalidInitData, or TelegramNotLinked when that Telegram is
    linked to no one: logging out everywhere unlinks it (#313), so a
    session ended that way does not come back from Telegram. Needs the bot
    token configured."""
    assert settings.TELEGRAM_BOT_TOKEN is not None
    telegram_user_id = telegram_service.checked_telegram_user_id(
        init_data,
        bot_token=settings.TELEGRAM_BOT_TOKEN,
        now=datetime.now(UTC),
        max_age=timedelta(minutes=settings.TELEGRAM_INIT_DATA_MAX_AGE_MINUTES),
    )
    user_id = await telegram_service.linked_user_id(session, telegram_user_id)
    user = await session.get(User, user_id) if user_id is not None else None
    if user is None:
        raise TelegramNotLinked
    if await mfa.is_enabled(session, user.id):
        return await mfa.start_login(session, user, by_password=False)
    return create_access_token(user.id, user.token_version)


async def _rehash(session: AsyncSession, user: User, password: str) -> None:
    """Hash the right password again with the current parameters (#328).
    Only over the hash just checked: a password changed meanwhile stays."""
    await session.execute(
        update(User)
        .where(User.id == user.id, User.password_hash == user.password_hash)
        .values(password_hash=await hash_password(password))
        .execution_options(synchronize_session=False)
    )


async def is_revoked(session: AsyncSession, jti: str) -> bool:
    """Whether the token with this id was logged out on its device (#328)."""
    return bool(await session.scalar(select(exists().where(RevokedToken.jti == jti))))


async def logout(session: AsyncSession, claims: TokenClaims) -> None:
    """End the session of this one token (#328): its id is kept until the
    token would have expired, and get_current_user turns it away. The user's
    other devices, Telegram and Google Calendar stay as they are. Tokens
    revoked earlier that have expired by now are deleted on the way."""
    await session.execute(
        insert(RevokedToken)
        .values(jti=claims.jti, user_id=claims.user_id, expires_at=claims.expires_at)
        .on_conflict_do_nothing(index_elements=[RevokedToken.jti])
    )
    # Rows another logout is deleting at the same moment are skipped, not
    # waited for: two logouts never queue up, nor deadlock, over the same rows.
    expired = (
        select(RevokedToken.jti)
        .where(RevokedToken.expires_at < datetime.now(UTC))
        .with_for_update(skip_locked=True)
    )
    await session.execute(delete(RevokedToken).where(RevokedToken.jti.in_(expired)))


async def change_password(
    session: AsyncSession, user: User, current: str, new: str
) -> tuple[str, GoogleAccess | None]:
    """Set a new password and end every session of the user (#237): their
    tokens stop working, on this device too, and Telegram and Google
    Calendar are disconnected (#313). Returns a token for this device to go
    on with, and the Google access to give up after committing. Raises
    WrongPassword, WeakPassword (#207: the same rules as at registration,
    judged only once the current password is right), SessionEnded, or
    NoPassword for a user who signs in with Google only (#209)."""
    if user.password_hash is None:
        raise NoPassword
    if not await verify_password(user.password_hash, current):
        raise WrongPassword
    await passwords.check_new(new, user.email)
    version = await _new_token_version(session, user, password_hash=await hash_password(new))
    # An older reset link must not undo the change, and the owner hears of it
    # in case it was not them (#208).
    await mail_service.forget_reset_tokens(session, user.id)
    if user.email_verified_at is not None:  # an unconfirmed one may be a stranger's
        await mail_service.queue(session, user.id, MailKind.PASSWORD_CHANGED)
    return create_access_token(user.id, version), await _disconnect(session, user.id)


async def set_password(session: AsyncSession, user: User, new: str) -> None:
    """Give a password to a user who signs in with Google only (#209), so
    they can also log in with their email. Sessions stay: nothing was taken
    from the user. The owner hears of it, in case it was not them. Raises
    WeakPassword (#207), HasPassword, also when another request set one
    meanwhile, or SessionEnded if every session ended since the request's
    token was checked (#313): a password must not outlive a logout."""
    if user.password_hash is not None:
        raise HasPassword
    await passwords.check_new(new, user.email)
    done = await session.scalar(
        update(User)
        .where(
            User.id == user.id,
            User.password_hash.is_(None),
            User.token_version == user.token_version,
        )
        .values(password_hash=await hash_password(new))
        .returning(User.id)
        .execution_options(synchronize_session="fetch")
    )
    if done is None:
        current = await session.scalar(select(User.token_version).where(User.id == user.id))
        if current != user.token_version:
            raise SessionEnded
        raise HasPassword
    if user.email_verified_at is not None:
        await mail_service.queue(session, user.id, MailKind.PASSWORD_SET)


async def logout_everywhere(session: AsyncSession, user: User) -> GoogleAccess | None:
    """End every session of the user, this one too (#237), and disconnect
    Telegram and Google Calendar (#313). Returns the Google access to give up
    after committing. Raises SessionEnded."""
    await _new_token_version(session, user)
    return await _disconnect(session, user.id)


async def give_up_google(session: AsyncSession, user_id: int, access: GoogleAccess | None) -> None:
    """After the commit: revoke at Google the access that ending the
    sessions forgot, if any. Whatever Google answers, it stays forgotten.
    Never raises: the change is committed, and a password change must still
    hand this device its new token."""
    if access is None:
        return
    try:
        await integrations_service.give_up_google(session, user_id, access)
    except Exception:
        logger.warning("Google access of user %s not given up", user_id, exc_info=True)


async def _disconnect(session: AsyncSession, user_id: int) -> GoogleAccess | None:
    """Only after the token version went up: a request whose session was
    ended meanwhile (SessionEnded) disconnects nothing. Google sign-in goes
    too, unless the user has no password (#209), and then the passkeys,
    unless no password or Google sign-in is left (#211), and the AI
    provider keys (#33)."""
    await telegram_service.unlink(session, user_id)
    await ai_service.forget_after_sessions_end(session, user_id)
    await google_login.forget_after_sessions_end(session, user_id)
    await passkeys.forget_after_sessions_end(session, user_id)
    return await integrations_service.forget_google(session, user_id)


async def _new_token_version(session: AsyncSession, user: User, **changes: str) -> int:
    """Raise the user's token version, so every token made before no longer
    authenticates, together with `changes` to the user's row. Only from the
    version the request authenticated with: if another request raised it
    meanwhile, this token was ended too and nothing changes (SessionEnded)."""
    version = await session.scalar(
        update(User)
        .where(User.id == user.id, User.token_version == user.token_version)
        .values(token_version=User.token_version + 1, **changes)
        .returning(User.token_version)
        # The user object is the one get_current_user loaded: keep it current.
        .execution_options(synchronize_session="fetch")
    )
    if version is None:
        raise SessionEnded
    return version
