"""Signing in with Google (#209), and the Google account of Settings →
Sign-in methods. Nothing here commits, except where a function says so.

start gives the address of Google's page and a binding: a random secret the
browser keeps (sessionStorage) and brings to the callback. The state, which
Google hands back, carries the binding's hash, the PKCE verifier and the
nonce, encrypted (encrypt_state, #328), and lives STATE_LIFETIME. So a
callback link that someone else made, with their code and their state, signs
nobody in to their account in this browser (login CSRF): this browser has
another binding. A code works once at Google; the nonce ties the ID token to
this sign-in.

Who signed in is matched by Google's stable account id, never by the email
alone:

- an account id already linked signs in to its user;
- a new one whose address belongs to a user is linked to that user only if
  Google says the account owns the address and the user confirmed it with
  TaskFlow (#208): an address nobody confirmed may have been registered by
  someone else, who knows its password (AccountNotConfirmed). Nor once the
  user's Google sign-in was removed (GoogleRemoved): removing it must stop
  that Google account, not last until its next sign-in. Nor unless Google
  is the authority for the address, Gmail or Google Workspace
  (LinkFromSettings): of another address Google checked the mailbox only
  once, maybe years ago, and it may belong to the user by now. Nor when
  the user turned two-step login on (#210, LinkFromSettings too): Google
  sign-in skips the code, so only the user, logged in with it, adds Google;
- a new one whose address nobody has makes a user without a password and
  with the address confirmed, if Google says the account owns it.

A user without a password or a passkey (#211) cannot unlink Google
(LastSignInMethod), and
ending every session (a password change or reset, logging out everywhere)
unlinks Google from a user who has a password: a stolen token may have
linked the thief's Google account (forget_after_sessions_end, as #313 does
for Telegram and the calendar)."""

import hashlib
import hmac
import json
import logging
import secrets
from dataclasses import dataclass
from datetime import UTC, datetime

from sqlalchemy import delete, exists, func, select, update
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.encryption import DecryptionError, decrypt_state, encrypt_state
from app.core.security import create_access_token
from app.modules.google_login.models import GoogleLogin
from app.modules.integrations import google
from app.modules.mail import service as mail_service
from app.modules.mail.messages import MailKind
from app.modules.mfa.models import TwoFactor
from app.modules.passkeys.models import Passkey
from app.modules.users import service as user_service
from app.modules.users.models import User

logger = logging.getLogger(__name__)

STATE_LIFETIME = 600  # seconds to pick an account on Google's page
LOGIN = "login"  # signing in (or up) from the login or register page
LINK = "link"  # adding Google to the signed-in user, from Settings
# users.email is shorter than an address Google may give.
_USER_EMAIL_MAX = 255

CodeRefused = google.CodeRefused
GoogleError = google.GoogleError
InvalidIdToken = google.InvalidIdToken
SessionEnded = user_service.SessionEnded


class InvalidState(Exception):
    """The state is made up, expired, of another purpose or user, or the
    browser brings another binding."""


class GoogleEmailUnusable(Exception):
    """Google gave no address it says the account owns: nobody can be
    signed up, nor found, by it."""


class AccountNotConfirmed(Exception):
    """A user has the Google account's address, but never confirmed it."""


class LinkFromSettings(Exception):
    """A user has the address, of which Google is not the authority: the
    user adds this Google account in Settings, after a login."""


class GoogleRemoved(Exception):
    """The user with the address removed Google sign-in, or it was removed
    when every session ended: only Settings adds it again."""


class AccountHasOtherGoogle(Exception):
    """The user with the address signs in with another Google account."""


class GoogleTaken(Exception):
    """The Google account signs in to another user."""


class AlreadyLinked(Exception):
    """The user signs in with a Google account already: unlink it first."""


class LastSignInMethod(Exception):
    """The user has no password and no passkey: without Google they could
    not sign in."""


@dataclass(frozen=True)
class Start:
    url: str
    binding: str  # for the browser to keep and bring back


def start(purpose: str, user_id: int | None = None) -> Start:
    """Google's sign-in page, for this purpose (and user, for LINK)."""
    verifier = secrets.token_urlsafe(32)
    nonce = secrets.token_urlsafe(16)
    binding = secrets.token_urlsafe(32)
    state = encrypt_state(
        json.dumps(
            {
                "purpose": purpose,
                "user_id": user_id,
                "verifier": verifier,
                "nonce": nonce,
                "binding": _hash(binding),
            }
        )
    )
    return Start(url=google.login_url(state, verifier, nonce), binding=binding)


def _hash(binding: str) -> str:
    return hashlib.sha256(binding.encode()).hexdigest()


def _open(state: str, binding: str, purpose: str, user_id: int | None) -> tuple[str, str]:
    """The verifier and the nonce of a state this browser started. Raises
    InvalidState."""
    try:
        started = json.loads(decrypt_state(state, ttl=STATE_LIFETIME))
        if (
            started["purpose"] != purpose
            or started["user_id"] != user_id
            or not hmac.compare_digest(started["binding"], _hash(binding))
        ):
            raise InvalidState
        return started["verifier"], started["nonce"]
    except (DecryptionError, ValueError, KeyError, TypeError) as exc:
        # A calendar state (#38) has no purpose: it is no sign-in's either.
        raise InvalidState from exc


async def _identify(code: str, verifier: str, nonce: str) -> google.GoogleIdentity:
    try:
        return await google.exchange_login_code(code, verifier, nonce)
    except google.CodeRefused:
        raise
    except google.InvalidIdToken as exc:
        # Not an outage: a token not made for this sign-in. Worth a look.
        logger.warning("Google sign-in refused, ID token not valid: %s", exc)
        raise
    except google.GoogleError as exc:
        logger.warning("Google sign-in failed: %s", exc)
        raise


async def sign_in(session: AsyncSession, *, code: str, state: str, binding: str) -> str:
    """An access token for whoever signed in with Google, signing them up if
    nobody has their address. Raises InvalidState, CodeRefused, GoogleError,
    GoogleEmailUnusable, AccountNotConfirmed or AccountHasOtherGoogle.
    Google is asked before any transaction starts."""
    verifier, nonce = _open(state, binding, LOGIN, None)
    who = await _identify(code, verifier, nonce)
    user = await _linked_user(session, who)
    if user is None:
        try:
            user = await _link_by_email(session, who)
        except GoogleTaken:
            # The same Google account signed up or was added at the same
            # moment; gone again by now, it is a sign-in to try again.
            user = await _linked_user(session, who)
            if user is None:
                raise InvalidState from None
    return create_access_token(user.id, user.token_version)


async def _linked_user(session: AsyncSession, who: google.GoogleIdentity) -> User | None:
    """The user this Google account signs in to, with the address Google
    gives now kept for Settings."""
    user = await session.scalar(
        select(User)
        .join(GoogleLogin, GoogleLogin.user_id == User.id)
        .where(GoogleLogin.account_id == who.account_id)
    )
    if user is not None and who.email is not None:
        await session.execute(
            update(GoogleLogin)
            .where(
                GoogleLogin.account_id == who.account_id,
                GoogleLogin.email.is_distinct_from(who.email),
            )
            .values(email=who.email)
        )
    return user


async def _link_by_email(session: AsyncSession, who: google.GoogleIdentity) -> User:
    """Link a Google account no user has to the user with its address, or
    to a new user. A sign-up racing a registration of the same address
    finds that user instead. A new user whose link fails (GoogleTaken: the
    Google account was added to another user meanwhile) is not kept."""
    if who.email is None or not who.email_verified or len(who.email) > _USER_EMAIL_MAX:
        raise GoogleEmailUnusable
    user = await user_service.get_by_email(session, who.email)
    if user is None:
        try:
            async with session.begin_nested():
                user = await user_service.register_user(session, who.email, None)
                # Google says the account owns the address: as good as the
                # link of a confirmation email (#208), so none is sent.
                user.email_verified_at = datetime.now(UTC)
                await _insert_link(session, user.id, who)
            return user
        except user_service.EmailTaken:
            user = await user_service.get_by_email(session, who.email)
            if user is None:  # registered and deleted again meanwhile
                raise InvalidState from None
    if user.email_verified_at is None:
        raise AccountNotConfirmed
    if user.google_unlinked_at is not None:
        raise GoogleRemoved
    if not who.email_authoritative or await _has_two_factor(session, user.id):
        raise LinkFromSettings
    try:
        added = await _insert_link(session, user.id, who)
    except AlreadyLinked as exc:
        raise AccountHasOtherGoogle from exc
    if added:
        await mail_service.queue(session, user.id, MailKind.GOOGLE_LINKED)
    return user


async def _has_two_factor(session: AsyncSession, user_id: int) -> bool:
    return bool(
        await session.scalar(
            select(exists().where(TwoFactor.user_id == user_id, TwoFactor.enabled_at.is_not(None)))
        )
    )


async def _insert_link(session: AsyncSession, user_id: int, who: google.GoogleIdentity) -> bool:
    """Link the Google account to the user, or raise: AlreadyLinked if the
    user has another, GoogleTaken if the account signs in to another user.
    False if a concurrent request linked the same pair first."""
    linked = await session.scalar(
        insert(GoogleLogin)
        .values(user_id=user_id, account_id=who.account_id, email=who.email)
        .on_conflict_do_nothing()
        .returning(GoogleLogin.user_id)
    )
    if linked is not None:
        return True
    taken_by = await session.scalar(
        select(GoogleLogin.user_id).where(GoogleLogin.account_id == who.account_id)
    )
    if taken_by == user_id:
        return False
    if taken_by is not None:
        raise GoogleTaken
    raise AlreadyLinked


async def link(
    session: AsyncSession,
    user: User,
    *,
    code: str,
    state: str,
    binding: str,
    token_version: int,
) -> GoogleLogin:
    """From Settings: let the Google account sign in to this user. The
    state must be the one this user started. Raises InvalidState,
    CodeRefused, GoogleError, GoogleTaken, AlreadyLinked, or SessionEnded if
    every session ended since the request's token (token_version) was
    checked (#313). Commits before asking Google, so that no transaction
    waits for it."""
    verifier, nonce = _open(state, binding, LINK, user.id)
    await session.commit()
    who = await _identify(code, verifier, nonce)
    # Held until the caller commits: ending every session meanwhile waits,
    # and then unlinks this, or went first and this is refused.
    await user_service.hold_session(session, user.id, token_version)
    if await _insert_link(session, user.id, who):
        await mail_service.queue(session, user.id, MailKind.GOOGLE_LINKED)
    # Added by the user themselves: signing in with Google links by email
    # again from now on.
    await session.execute(
        update(User)
        .where(User.id == user.id, User.google_unlinked_at.is_not(None))
        .values(google_unlinked_at=None)
        .execution_options(synchronize_session=False)
    )
    login = await get(session, user.id)
    assert login is not None
    return login


async def get(session: AsyncSession, user_id: int) -> GoogleLogin | None:
    return await session.get(GoogleLogin, user_id, populate_existing=True)


async def unlink(session: AsyncSession, user: User) -> None:
    """Stop the user's Google account from signing in. Raises
    LastSignInMethod if the user has neither a password nor a passkey
    (#211). The user's row is locked first: a passkey removed at the same
    moment waits, and then counts this removal (and the other way round)."""
    await session.execute(select(User.id).where(User.id == user.id).with_for_update())
    result = await session.execute(
        delete(GoogleLogin)
        .where(
            GoogleLogin.user_id == user.id,
            exists().where(User.id == user.id, User.password_hash.is_not(None))
            | exists().where(Passkey.user_id == user.id),
        )
        .returning(GoogleLogin.user_id)
    )
    if result.one_or_none() is not None:
        await _mark_unlinked(session, user.id)
    elif await get(session, user.id) is not None:
        raise LastSignInMethod


async def forget_after_sessions_end(session: AsyncSession, user_id: int) -> None:
    """When every session of the user ends: unlink Google, unless the user
    has no password, for whom it is the only way in. Run after the password
    is changed in the same transaction."""
    result = await session.execute(
        delete(GoogleLogin)
        .where(
            GoogleLogin.user_id == user_id,
            exists().where(User.id == user_id, User.password_hash.is_not(None)),
        )
        .returning(GoogleLogin.user_id)
    )
    if result.one_or_none() is not None:
        await _mark_unlinked(session, user_id)


async def _mark_unlinked(session: AsyncSession, user_id: int) -> None:
    await session.execute(
        update(User)
        .where(User.id == user_id)
        .values(google_unlinked_at=func.now())
        .execution_options(synchronize_session=False)
    )
