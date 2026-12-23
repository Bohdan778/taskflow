"""Passkeys (#211): adding one in Settings, signing in with one, listing and
removing them. WebAuthn's checks are py_webauthn's; this module keeps the
challenges, the passkeys and the rules around them. Nothing here commits,
except where a function says so.

A ceremony has two steps. start_* gives the browser the options for
navigator.credentials (a random challenge among them) and a ceremony id to
bring back with the answer. finish_* takes the ceremony out of the table
and commits that, so it works once even when the answer is refused, then
checks the answer: signed by the passkey's key over the challenge, made on
WEBAUTHN_ORIGIN for WEBAUTHN_RP_ID, with the user verified on the device
(fingerprint, face, PIN). A passkey therefore stands for two factors, the
device and the user on it, and a later second step (#210) skips it.

Rules around them:

- a passkey is added only for the user who started, and only while their
  session lasts: ending every session meanwhile refuses it (SessionEnded);
- the last way in cannot be removed: a passkey goes only while the user has
  a password, a Google sign-in or another passkey, and Google sign-in
  likewise goes only with a password or a passkey left (LastSignInMethod).
  Both lock the user's row first, so two removals at once cannot leave the
  account without a way in;
- ending every session (a password change or reset, logging out
  everywhere) removes every passkey while the user keeps another way in, a
  password or Google sign-in: a stolen token may have added the thief's
  (forget_after_sessions_end, as #313 does for Telegram and the calendar).
  A user with passkeys only keeps them, as they are the only way in;
- a passkey whose signature counter went back is refused: a copy of it may
  be in use. Synced passkeys keep the counter at 0 and are not judged by it.
"""

import hashlib
import json
import logging
import secrets
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Any

from sqlalchemy import delete, exists, func, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession
from webauthn import (
    generate_authentication_options,
    generate_registration_options,
    options_to_json,
    verify_authentication_response,
    verify_registration_response,
)
from webauthn.helpers import parse_authentication_credential_json
from webauthn.helpers.exceptions import WebAuthnException
from webauthn.helpers.structs import (
    AuthenticatorSelectionCriteria,
    AuthenticatorTransport,
    PublicKeyCredentialDescriptor,
    ResidentKeyRequirement,
    UserVerificationRequirement,
)

from app.core.config import settings
from app.core.security import create_access_token
from app.modules.google_login.models import GoogleLogin
from app.modules.mail import service as mail_service
from app.modules.mail.messages import MailKind
from app.modules.passkeys.models import (
    CREDENTIAL_ID_MAX,
    PUBLIC_KEY_MAX,
    Passkey,
    PasskeyCeremony,
    PasskeyUser,
)
from app.modules.users import service as user_service
from app.modules.users.models import User

logger = logging.getLogger(__name__)

CEREMONY_LIFETIME = timedelta(minutes=5)
# What the browser is told to wait for the user, in milliseconds: the
# ceremony outlives it, so a passkey picked at the last moment still counts.
_BROWSER_TIMEOUT_MS = 240_000
MAX_PASSKEYS = 20  # per user
REGISTER = "register"
LOGIN = "login"
DEFAULT_NAME = "Passkey"
_RP_NAME = "TaskFlow"
# COSE algorithms, as py_webauthn's default: EdDSA, ES256, RS256.
_TRANSPORTS = {t.value for t in AuthenticatorTransport}

SessionEnded = user_service.SessionEnded
# A refused answer, or one py_webauthn could not read at all: base64url that
# is not, a field of the wrong type.
_UNREADABLE = (WebAuthnException, ValueError, KeyError, TypeError, AttributeError)


class CeremonyInvalid(Exception):
    """The ceremony id is unknown, expired, already used, or another user's."""


class PasskeyRefused(Exception):
    """The browser's answer does not hold up: not signed by the passkey, made
    on another site or for another challenge, the user not verified, or a
    signature counter that went back."""


class UnknownPasskey(Exception):
    """No user has this passkey: removed, or never added here."""


class PasskeyTaken(Exception):
    """This passkey was added already, to this user or another."""


class TooManyPasskeys(Exception):
    """The user has MAX_PASSKEYS already."""


class LastSignInMethod(Exception):
    """Without it the user could not sign in."""


class NotFound(Exception):
    """The user has no passkey with this id."""


@dataclass(frozen=True)
class Started:
    ceremony: str  # for the browser to bring back
    options: dict[str, Any]  # for navigator.credentials, as JSON


def _hash(ceremony: str) -> str:
    return hashlib.sha256(ceremony.encode()).hexdigest()


async def _new_ceremony(
    session: AsyncSession,
    purpose: str,
    challenge: bytes,
    *,
    user_id: int | None = None,
    user_handle: bytes | None = None,
    token_version: int | None = None,
) -> str:
    """Store a ceremony and give its id. Expired ones go on the way; rows
    another request is deleting at the same moment are skipped."""
    expired = (
        select(PasskeyCeremony.id_hash)
        .where(PasskeyCeremony.expires_at < func.now())
        .with_for_update(skip_locked=True)
    )
    await session.execute(delete(PasskeyCeremony).where(PasskeyCeremony.id_hash.in_(expired)))
    ceremony = secrets.token_urlsafe(32)
    session.add(
        PasskeyCeremony(
            id_hash=_hash(ceremony),
            purpose=purpose,
            challenge=challenge,
            user_id=user_id,
            user_handle=user_handle,
            token_version=token_version,
            # The database's clock, as the checks use: not the app's.
            expires_at=func.now() + CEREMONY_LIFETIME,
        )
    )
    return ceremony


async def _take_ceremony(
    session: AsyncSession, ceremony: str, purpose: str, user_id: int | None
) -> PasskeyCeremony:
    """Take the ceremony out of the table, and commit: it works once, also
    when its answer is then refused. Raises CeremonyInvalid."""
    taken = await session.scalar(
        delete(PasskeyCeremony)
        .where(
            PasskeyCeremony.id_hash == _hash(ceremony),
            PasskeyCeremony.purpose == purpose,
            PasskeyCeremony.user_id.is_not_distinct_from(user_id),
            PasskeyCeremony.expires_at > func.now(),
        )
        .returning(PasskeyCeremony)
    )
    await session.commit()
    if taken is None:
        raise CeremonyInvalid
    return taken


def _options(options: Any) -> dict[str, Any]:
    result: dict[str, Any] = json.loads(options_to_json(options))
    return result


async def _user_handle(session: AsyncSession, user_id: int) -> bytes:
    """The user's handle, made random with their first passkey and kept for
    good (PasskeyUser). Two first passkeys at the same moment get the same."""
    await session.execute(
        insert(PasskeyUser)
        .values(user_id=user_id, user_handle=secrets.token_bytes(32))
        .on_conflict_do_nothing(index_elements=[PasskeyUser.user_id])
    )
    handle = await session.scalar(
        select(PasskeyUser.user_handle).where(PasskeyUser.user_id == user_id)
    )
    assert handle is not None
    return handle


async def check_room(session: AsyncSession, user_id: int) -> None:
    """Raise TooManyPasskeys when the user has MAX_PASSKEYS: said before
    the password or a code is asked for (#395)."""
    count = await session.scalar(
        select(func.count()).select_from(Passkey).where(Passkey.user_id == user_id)
    )
    if (count or 0) >= MAX_PASSKEYS:
        raise TooManyPasskeys


async def start_registration(session: AsyncSession, user: User) -> Started:
    """Options to add a passkey to this user. The passkeys the user has are
    listed, so a device that keeps one of them says so instead of adding
    another. Raises TooManyPasskeys."""
    passkeys = await list_passkeys(session, user.id)
    if len(passkeys) >= MAX_PASSKEYS:
        raise TooManyPasskeys
    handle = await _user_handle(session, user.id)
    challenge = secrets.token_bytes(32)
    options = generate_registration_options(
        rp_id=settings.WEBAUTHN_RP_ID,
        rp_name=_RP_NAME,
        user_id=handle,
        user_name=user.email,
        user_display_name=user.email,
        challenge=challenge,
        timeout=_BROWSER_TIMEOUT_MS,
        authenticator_selection=AuthenticatorSelectionCriteria(
            # A discoverable passkey: the browser finds it with no email typed.
            resident_key=ResidentKeyRequirement.REQUIRED,
            user_verification=UserVerificationRequirement.REQUIRED,
        ),
        exclude_credentials=[
            PublicKeyCredentialDescriptor(
                id=p.credential_id,
                transports=[AuthenticatorTransport(t) for t in p.transports if t in _TRANSPORTS],
            )
            for p in passkeys
        ],
    )
    ceremony = await _new_ceremony(
        session,
        REGISTER,
        challenge,
        user_id=user.id,
        user_handle=handle,
        token_version=user.token_version,
    )
    return Started(ceremony=ceremony, options=_options(options))


async def finish_registration(
    session: AsyncSession,
    user: User,
    *,
    ceremony: str,
    credential: dict[str, Any],
    name: str | None,
    token_version: int,
) -> Passkey:
    """Add the passkey the browser made for this user's ceremony. Commits
    the ceremony's use first. Raises CeremonyInvalid, PasskeyRefused,
    PasskeyTaken, TooManyPasskeys, or SessionEnded if every session ended
    since the ceremony started or since the request's token was checked."""
    started = await _take_ceremony(session, ceremony, REGISTER, user.id)
    try:
        verified = verify_registration_response(
            credential=credential,
            expected_challenge=started.challenge,
            expected_rp_id=settings.WEBAUTHN_RP_ID,
            expected_origin=settings.WEBAUTHN_ORIGIN,
            require_user_verification=True,
        )
    except _UNREADABLE as exc:
        logger.info("passkey not added, the answer was refused: %s", exc)
        raise PasskeyRefused from exc
    if (
        not 1 <= len(verified.credential_id) <= CREDENTIAL_ID_MAX
        or not 1 <= len(verified.credential_public_key) <= PUBLIC_KEY_MAX
    ):
        raise PasskeyRefused
    if started.token_version != token_version:
        raise SessionEnded
    await _lock_user(session, user.id, token_version)
    if await session.scalar(
        select(exists().where(Passkey.credential_id == verified.credential_id))
    ):
        raise PasskeyTaken
    count = await session.scalar(
        select(func.count()).select_from(Passkey).where(Passkey.user_id == user.id)
    )
    if (count or 0) >= MAX_PASSKEYS:
        raise TooManyPasskeys
    assert started.user_handle is not None
    passkey = Passkey(
        user_id=user.id,
        credential_id=verified.credential_id,
        user_handle=started.user_handle,
        public_key=verified.credential_public_key,
        sign_count=verified.sign_count,
        transports=_transports(credential),
        name=name or DEFAULT_NAME,
        backed_up=verified.credential_backed_up,
    )
    session.add(passkey)
    try:
        async with session.begin_nested():
            await session.flush()
    except IntegrityError as exc:  # added to another user at the same moment
        raise PasskeyTaken from exc
    if user.email_verified_at is not None:  # an unconfirmed one may be a stranger's
        await mail_service.queue(session, user.id, MailKind.PASSKEY_ADDED)
    return passkey


def _transports(credential: dict[str, Any]) -> list[str]:
    response = credential.get("response")
    found = response.get("transports") if isinstance(response, dict) else None
    if not isinstance(found, list):
        return []
    return sorted({t for t in found if isinstance(t, str) and t in _TRANSPORTS})


async def _lock_user(session: AsyncSession, user_id: int, token_version: int | None) -> None:
    """Lock the user's row until the caller commits: changes to the user's
    ways in queue up, and ending every session waits, then removes what this
    added, or went first and this raises SessionEnded (#313). FOR UPDATE
    holds off the token version's update too."""
    query = select(User.id).where(User.id == user_id).with_for_update()
    if token_version is not None:
        query = query.where(User.token_version == token_version)
    if await session.scalar(query) is None:
        raise SessionEnded


async def start_login(session: AsyncSession) -> Started:
    """Options to sign in with any passkey of this site: the browser offers
    the user's own, with no email typed."""
    challenge = secrets.token_bytes(32)
    options = generate_authentication_options(
        rp_id=settings.WEBAUTHN_RP_ID,
        challenge=challenge,
        timeout=_BROWSER_TIMEOUT_MS,
        user_verification=UserVerificationRequirement.REQUIRED,
    )
    ceremony = await _new_ceremony(session, LOGIN, challenge)
    return Started(ceremony=ceremony, options=_options(options))


async def finish_login(session: AsyncSession, *, ceremony: str, credential: dict[str, Any]) -> str:
    """An access token for the owner of the passkey that answered. Commits
    the ceremony's use first. Raises CeremonyInvalid, UnknownPasskey or
    PasskeyRefused."""
    started = await _take_ceremony(session, ceremony, LOGIN, None)
    try:
        parsed = parse_authentication_credential_json(credential)
    except _UNREADABLE as exc:
        raise PasskeyRefused from exc
    passkey = await session.scalar(
        select(Passkey).where(Passkey.credential_id == parsed.raw_id).with_for_update()
    )
    if passkey is None:
        raise UnknownPasskey
    handle = parsed.response.user_handle
    if handle is not None and handle != passkey.user_handle:
        raise PasskeyRefused
    try:
        verified = verify_authentication_response(
            credential=parsed,
            expected_challenge=started.challenge,
            expected_rp_id=settings.WEBAUTHN_RP_ID,
            expected_origin=settings.WEBAUTHN_ORIGIN,
            credential_public_key=passkey.public_key,
            credential_current_sign_count=passkey.sign_count,
            require_user_verification=True,
        )
    except _UNREADABLE as exc:
        logger.warning("passkey %s refused at a login: %s", passkey.id, exc)
        raise PasskeyRefused from exc
    passkey.sign_count = verified.new_sign_count
    passkey.backed_up = verified.credential_backed_up
    passkey.last_used_at = datetime.now(UTC)
    user = await session.get(User, passkey.user_id)
    assert user is not None  # the passkey goes with the user (ON DELETE CASCADE)
    return create_access_token(user.id, user.token_version)


async def list_passkeys(session: AsyncSession, user_id: int) -> list[Passkey]:
    result = await session.scalars(
        select(Passkey).where(Passkey.user_id == user_id).order_by(Passkey.created_at, Passkey.id)
    )
    return list(result)


async def remove(session: AsyncSession, user: User, passkey_id: int) -> None:
    """Remove one of the user's passkeys. Raises NotFound, or
    LastSignInMethod if the user would have no way in left."""
    await _lock_user(session, user.id, None)
    passkey = await session.scalar(
        select(Passkey).where(Passkey.id == passkey_id, Passkey.user_id == user.id)
    )
    if passkey is None:
        raise NotFound
    others = await session.scalar(
        select(
            exists().where(User.id == user.id, User.password_hash.is_not(None))
            | exists().where(GoogleLogin.user_id == user.id)
            | exists().where(Passkey.user_id == user.id, Passkey.id != passkey_id)
        )
    )
    if not others:
        raise LastSignInMethod
    await session.delete(passkey)


async def forget_after_sessions_end(session: AsyncSession, user_id: int) -> None:
    """When every session of the user ends: remove every passkey, unless no
    other way in is left, neither a password nor Google sign-in. Run after
    the password is changed and Google sign-in handled, in the same
    transaction, which holds the user's row."""
    await session.execute(
        delete(Passkey).where(
            Passkey.user_id == user_id,
            exists().where(User.id == user_id, User.password_hash.is_not(None))
            | exists().where(GoogleLogin.user_id == user_id),
        )
    )
