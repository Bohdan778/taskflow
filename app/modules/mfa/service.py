"""Two-step login (#210): an authenticator app (TOTP, RFC 6238) and backup
codes. Nothing here commits: the caller commits, also after WrongCode, so
that the attempt counts.

Setting it up in Settings takes the password (start_setup), so a stolen
token alone cannot put the thief's app on the account and lock the owner
out; a user who signs in with Google only sets a password first. The app
then shows a code for the new secret, and only that code turns the second
step on (enable), with BACKUP_CODES backup codes, shown once.

A password login of a user with the app turned on gives no access token,
but a pending login (start_login) whose token, with a code of the app or a
backup code, gives one (finish_login). Google sign-in (#209) and passkeys
(#211) skip the second step: Google has its own, and a passkey stands for
two factors already. The Telegram Mini App (#204) does not: it asks for the
code too.

A code of the app works within one time step either side of now, and once:
the step of the last code accepted is kept, and no code of it or of an
earlier step works again. A backup code works once. Every use of a code
locks the user's TwoFactor row, so two requests cannot use one code twice.
Wrong codes are counted per pending login (ATTEMPTS_MAX, then it ends) and
per user over all their pending logins and the codes typed in Settings
(FAILURES_MAX within FAILURES_WINDOW), in the database, so the limit holds
when Redis is down.
Whoever knows the password can make the owner wait that window, but not
guess on.

Ending every session (a password change or reset, logging out everywhere)
keeps the second step: unlike a linked Telegram (#313), a stolen token
cannot have set it up. Pending logins and setups from before end with the
sessions, through the token version they keep."""

import base64
import hashlib
import hmac
import logging
import re
import secrets
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from urllib.parse import quote, urlencode

from sqlalchemy import delete, func, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.core.encryption import DecryptionError, decrypt, encrypt
from app.core.security import create_access_token, verify_password
from app.modules.mail import service as mail_service
from app.modules.mail.messages import MailKind
from app.modules.mfa.models import BackupCode, TwoFactor, TwoFactorLogin
from app.modules.users import service as user_service
from app.modules.users.models import User

DIGITS = 6
PERIOD = 30  # seconds per time step
_WINDOW = 1  # steps accepted either side of now: a clock off by up to 30 s
_SECRET_BYTES = 20  # 160 bits, as RFC 4226 recommends; 32 base32 characters
ISSUER = "TaskFlow"
SETUP_LIFETIME = timedelta(minutes=15)  # to scan the code and type one
LOGIN_LIFETIME = timedelta(minutes=5)  # to open the app and type a code
ATTEMPTS_MAX = 5  # wrong codes per pending login
FAILURES_MAX = 10  # wrong codes per user within FAILURES_WINDOW
FAILURES_WINDOW = timedelta(minutes=15)
BACKUP_CODES = 10
# Backup codes: 10 characters without look-alikes (0/o, 1/l/i), about 49
# bits each, shown as two groups of five. Hashed with SHA-256: unlike a
# password, a random code of 49 bits needs no slow hash.
_BACKUP_ALPHABET = "23456789abcdefghjkmnpqrstuvwxyz"
_BACKUP_LENGTH = 10
_TOTP_CODE = re.compile(rf"[0-9]{{{DIGITS}}}")
_BACKUP_CODE = re.compile(rf"[{_BACKUP_ALPHABET}]{{{_BACKUP_LENGTH}}}")

SessionEnded = user_service.SessionEnded

logger = logging.getLogger(__name__)


class Unavailable(Exception):
    """This server has no CREDENTIALS_ENCRYPTION_KEY to keep secrets with,
    or not the one a user's secret was encrypted with: no code of the app
    can be checked. Nothing is counted against the user then."""


class NoPassword(Exception):
    """The user signs in with Google only (#209): set a password first."""


class WrongPassword(Exception):
    """The password given to confirm is not the user's."""


class AlreadyEnabled(Exception):
    """The second step is on already: turn it off to set up another app."""


class NotEnabled(Exception):
    """The user has no second step turned on."""


class NoSetup(Exception):
    """No setup under way: none started, expired, or started before every
    session ended."""


class WrongCode(Exception):
    """The code is not one the app shows now, was used already, or is no
    unused backup code. The caller commits, so the attempt counts."""

    def __init__(self, attempts_left: int | None = None):
        super().__init__()
        self.attempts_left = attempts_left


class InvalidLogin(Exception):
    """The pending login is unknown, expired, out of attempts, or ended
    with every session; or its user turned the second step off meanwhile."""


class TooManyFailures(Exception):
    """Too many wrong codes for this user lately: wait retry_after seconds."""

    def __init__(self, retry_after: int):
        super().__init__()
        self.retry_after = retry_after


# --- TOTP ------------------------------------------------------------------


def new_secret() -> str:
    """A random secret in base32 without padding, as authenticator apps take it."""
    return base64.b32encode(secrets.token_bytes(_SECRET_BYTES)).decode().rstrip("=")


def _key(secret: str) -> bytes:
    return base64.b32decode(secret + "=" * (-len(secret) % 8))


def code_at(secret: str, step: int) -> str:
    """The code of this time step (HOTP of RFC 4226 over the step, SHA-1:
    what every authenticator app does by default)."""
    digest = hmac.new(_key(secret), step.to_bytes(8, "big"), hashlib.sha1).digest()
    offset = digest[-1] & 0x0F
    number = int.from_bytes(digest[offset : offset + 4], "big") & 0x7FFFFFFF
    return str(number % 10**DIGITS).zfill(DIGITS)


def step_at(moment: datetime) -> int:
    return int(moment.timestamp()) // PERIOD


def matching_step(secret: str, code: str, now: datetime, after: int | None) -> int | None:
    """The time step within _WINDOW of now whose code this is, later than
    `after` (the step of the last code accepted), or None."""
    if not _TOTP_CODE.fullmatch(code):
        return None
    current = step_at(now)
    found = None
    for step in range(current - _WINDOW, current + _WINDOW + 1):
        # Every step is compared, so the time does not tell which matched.
        if hmac.compare_digest(code_at(secret, step), code) and (after is None or step > after):
            found = step
    return found


def otpauth_uri(secret: str, email: str) -> str:
    """The address the QR code holds, in the format authenticator apps read
    (Key Uri Format): the label shows TaskFlow and the account's email."""
    label = quote(f"{ISSUER}:{email}", safe="@:")
    query = urlencode(
        {
            "secret": secret,
            "issuer": ISSUER,
            "algorithm": "SHA1",
            "digits": DIGITS,
            "period": PERIOD,
        }
    )
    return f"otpauth://totp/{label}?{query}"


# --- Backup codes ----------------------------------------------------------


def _new_backup_code() -> str:
    code = "".join(secrets.choice(_BACKUP_ALPHABET) for _ in range(_BACKUP_LENGTH))
    return f"{code[:5]}-{code[5:]}"


def _normalized(code: str) -> str:
    """A code as typed, without spaces and dashes, in lower case."""
    return re.sub(r"[\s-]", "", code).lower()


def _backup_hash(user_id: int, code: str) -> str:
    # With the user's id: one code made for two users stays two rows.
    return hashlib.sha256(f"{user_id}:{code}".encode()).hexdigest()


async def _replace_backup_codes(session: AsyncSession, user_id: int) -> list[str]:
    """BACKUP_CODES new codes for the user; the old ones stop working."""
    await session.execute(delete(BackupCode).where(BackupCode.user_id == user_id))
    codes = [_new_backup_code() for _ in range(BACKUP_CODES)]
    session.add_all(
        BackupCode(user_id=user_id, code_hash=_backup_hash(user_id, _normalized(c))) for c in codes
    )
    await session.flush()
    return codes


# --- State -----------------------------------------------------------------


@dataclass(frozen=True)
class Status:
    enabled: bool
    enabled_at: datetime | None
    backup_codes_left: int


async def status(session: AsyncSession, user_id: int) -> Status:
    enabled_at = await session.scalar(
        select(TwoFactor.enabled_at).where(TwoFactor.user_id == user_id)
    )
    left = 0
    if enabled_at is not None:
        left = (
            await session.scalar(
                select(func.count()).select_from(BackupCode).where(BackupCode.user_id == user_id)
            )
            or 0
        )
    return Status(enabled=enabled_at is not None, enabled_at=enabled_at, backup_codes_left=left)


async def is_enabled(session: AsyncSession, user_id: int) -> bool:
    return (
        await session.scalar(
            select(TwoFactor.user_id).where(
                TwoFactor.user_id == user_id, TwoFactor.enabled_at.is_not(None)
            )
        )
        is not None
    )


async def _locked(session: AsyncSession, user_id: int) -> TwoFactor | None:
    return await session.scalar(
        select(TwoFactor).where(TwoFactor.user_id == user_id).with_for_update()
    )


# --- Settings --------------------------------------------------------------


@dataclass(frozen=True)
class Setup:
    secret: str
    otpauth_uri: str


async def start_setup(session: AsyncSession, user: User, password: str) -> Setup:
    """A new secret for the user's app, kept until enable or SETUP_LIFETIME;
    a setup started earlier is replaced. Raises Unavailable, NoPassword,
    WrongPassword, AlreadyEnabled or SessionEnded."""
    if not settings.CREDENTIALS_ENCRYPTION_KEY:
        raise Unavailable
    if user.password_hash is None:
        raise NoPassword
    if not await verify_password(user.password_hash, password):
        raise WrongPassword
    await user_service.hold_session(session, user.id, user.token_version)
    secret = new_secret()
    values = {
        "secret": encrypt(secret),
        "token_version": user.token_version,
        "created_at": func.now(),
    }
    started = await session.scalar(
        insert(TwoFactor)
        .values(user_id=user.id, **values)
        .on_conflict_do_update(
            index_elements=[TwoFactor.user_id],
            set_=values,
            where=TwoFactor.enabled_at.is_(None),
        )
        .returning(TwoFactor.user_id)
    )
    if started is None:
        raise AlreadyEnabled
    return Setup(secret=secret, otpauth_uri=otpauth_uri(secret, user.email))


async def enable(session: AsyncSession, user: User, code: str) -> list[str]:
    """Turn the second step on with a code the app shows for the new
    secret; returns the backup codes, to show once. Raises NoSetup,
    AlreadyEnabled, WrongCode or SessionEnded."""
    await user_service.hold_session(session, user.id, user.token_version)
    row = await _locked(session, user.id)
    if row is None:
        raise NoSetup
    if row.enabled_at is not None:
        raise AlreadyEnabled
    now = datetime.now(UTC)
    if row.created_at <= now - SETUP_LIFETIME or row.token_version != user.token_version:
        raise NoSetup
    try:
        secret = decrypt(row.secret)
    except DecryptionError as e:  # the key was changed since: start again
        raise NoSetup from e
    step = matching_step(secret, _normalized(code), now, None)
    if step is None:
        raise WrongCode
    row.enabled_at = now
    row.last_step = step
    codes = await _replace_backup_codes(session, user.id)
    await _tell(session, user, MailKind.TWO_FACTOR_ENABLED)
    return codes


async def new_backup_codes(
    session: AsyncSession, user: User, *, password: str | None, code: str | None
) -> list[str]:
    """New backup codes, confirmed with the password or a code; the old ones
    stop working. Raises NotEnabled, WrongPassword, WrongCode (the caller
    commits, so it counts), TooManyFailures or Unavailable."""
    row = await _locked(session, user.id)
    if row is None or row.enabled_at is None:
        raise NotEnabled
    await _confirm(session, user, row, password=password, code=code)
    return await _replace_backup_codes(session, user.id)


async def disable(
    session: AsyncSession, user: User, *, password: str | None, code: str | None
) -> None:
    """Turn the second step off, confirmed with the password or a code
    (also a backup code, for a lost phone). The owner gets an email about
    it. Raises NotEnabled, WrongPassword, WrongCode (the caller commits, so
    it counts), TooManyFailures or Unavailable."""
    row = await _locked(session, user.id)
    if row is None or row.enabled_at is None:
        raise NotEnabled
    await _confirm(session, user, row, password=password, code=code)
    await session.execute(delete(TwoFactorLogin).where(TwoFactorLogin.user_id == user.id))
    await session.execute(delete(BackupCode).where(BackupCode.user_id == user.id))
    await session.delete(row)
    await _tell(session, user, MailKind.TWO_FACTOR_DISABLED)


async def _confirm(
    session: AsyncSession, user: User, row: TwoFactor, *, password: str | None, code: str | None
) -> None:
    """A wrong code here counts as at login, in the database: with Redis
    down a token holder must not guess codes without end."""
    if password is not None:
        if user.password_hash is None or not await verify_password(user.password_hash, password):
            raise WrongPassword
        return
    now = datetime.now(UTC)
    _check_failures(row, now)
    if code is None or await _use_code(session, row, code, now) is None:
        _count_failure(row, now)
        raise WrongCode


def _check_failures(row: TwoFactor, now: datetime) -> None:
    """Raise TooManyFailures while the user's wrong codes are at
    FAILURES_MAX within FAILURES_WINDOW; start the count again once the
    window is over."""
    if row.failures_since is not None and row.failures_since <= now - FAILURES_WINDOW:
        row.failures, row.failures_since = 0, None
    if row.failures >= FAILURES_MAX:
        assert row.failures_since is not None
        ends = row.failures_since + FAILURES_WINDOW
        raise TooManyFailures(max(int((ends - now).total_seconds()), 1))


def _count_failure(row: TwoFactor, now: datetime) -> None:
    row.failures += 1
    row.failures_since = row.failures_since or now


async def _use_code(session: AsyncSession, row: TwoFactor, code: str, now: datetime) -> str | None:
    """Use up a code of the app or a backup code of the user whose row is
    locked: "app" or "backup", or None when it is neither. Raises
    Unavailable when the secret does not decrypt: a missing or changed key
    is the server's fault, not a wrong code, and must not use up the user's
    attempts. Backup codes, passkeys, Google and the password (to turn it
    off) still work then."""
    typed = _normalized(code)
    if _TOTP_CODE.fullmatch(typed):
        try:
            secret = decrypt(row.secret)
        except DecryptionError as e:
            logger.error(
                "Two-step login secret of user %s does not decrypt:"
                " CREDENTIALS_ENCRYPTION_KEY is missing or changed",
                row.user_id,
            )
            raise Unavailable from e
        step = matching_step(secret, typed, now, row.last_step)
        if step is None:
            return None
        row.last_step = step
        return "app"
    if _BACKUP_CODE.fullmatch(typed):
        used = await session.scalar(
            delete(BackupCode)
            .where(
                BackupCode.user_id == row.user_id,
                BackupCode.code_hash == _backup_hash(row.user_id, typed),
            )
            .returning(BackupCode.id)
        )
        return "backup" if used is not None else None
    return None


async def _tell(session: AsyncSession, user: User, kind: MailKind) -> None:
    if user.email_verified_at is not None:  # an unconfirmed one may be a stranger's
        await mail_service.queue(session, user.id, kind)


# --- Login -----------------------------------------------------------------


@dataclass(frozen=True)
class Pending:
    token: str  # for the browser to bring back with the code
    expires_in: int  # seconds


def _hash(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


async def start_login(session: AsyncSession, user: User) -> Pending:
    """A pending login for a user whose password was right. Expired ones of
    anyone are deleted on the way."""
    expired = (
        select(TwoFactorLogin.token_hash)
        .where(TwoFactorLogin.expires_at < func.now())
        .with_for_update(skip_locked=True)
    )
    await session.execute(delete(TwoFactorLogin).where(TwoFactorLogin.token_hash.in_(expired)))
    token = secrets.token_urlsafe(32)
    session.add(
        TwoFactorLogin(
            token_hash=_hash(token),
            user_id=user.id,
            token_version=user.token_version,
            expires_at=datetime.now(UTC) + LOGIN_LIFETIME,
        )
    )
    await session.flush()
    return Pending(token=token, expires_in=int(LOGIN_LIFETIME.total_seconds()))


async def finish_login(session: AsyncSession, token: str, code: str) -> tuple[User, str]:
    """The user of the pending login and an access token for them, given a code of their app or a
    backup code; the pending login is used up. Raises InvalidLogin,
    TooManyFailures, Unavailable, or WrongCode, after which the caller
    commits."""
    token_hash = _hash(token)
    user_id = await session.scalar(
        select(TwoFactorLogin.user_id).where(TwoFactorLogin.token_hash == token_hash)
    )
    if user_id is None:
        raise InvalidLogin
    # The user's row first, then the pending login, as disable does: two
    # requests never wait for each other the other way round.
    row = await _locked(session, user_id)
    pending = await session.scalar(
        select(TwoFactorLogin).where(TwoFactorLogin.token_hash == token_hash).with_for_update()
    )
    now = datetime.now(UTC)
    if pending is None or pending.expires_at <= now:
        raise InvalidLogin
    user = await session.get(User, user_id)
    if (
        row is None
        or row.enabled_at is None
        or user is None
        or user.token_version != pending.token_version
    ):
        await session.delete(pending)
        raise InvalidLogin
    _check_failures(row, now)
    used = await _use_code(session, row, code, now)
    if used is None:
        pending.attempts += 1
        _count_failure(row, now)
        left = ATTEMPTS_MAX - pending.attempts
        if left <= 0:
            await session.delete(pending)
        raise WrongCode(attempts_left=max(left, 0))
    # The user's count of wrong codes is not started again: the owner's
    # own login would give whoever guesses with the password a fresh
    # FAILURES_MAX. It ends with its window.
    await session.delete(pending)
    if used == "backup":
        await _tell(session, user, MailKind.BACKUP_CODE_USED)
    return user, create_access_token(user.id, user.token_version)
