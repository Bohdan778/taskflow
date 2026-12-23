from typing import Any

from fastapi import APIRouter, Depends, Request, Response
from sqlalchemy.ext.asyncio import AsyncSession

from app.core import rate_limit
from app.core.config import settings
from app.core.database import get_session
from app.core.dependencies import get_current_user
from app.core.errors import ApiError
from app.modules.auth.schemas import Token
from app.modules.mfa import service
from app.modules.mfa.schemas import (
    BackupCodes,
    MfaConfirm,
    MfaEnable,
    MfaSetup,
    MfaSetupStart,
    MfaStatus,
    MfaVerify,
)
from app.modules.users.models import User

router = APIRouter(prefix="/auth/mfa", tags=["auth"])

_WRONG_PASSWORD: dict[int | str, dict[str, Any]] = {
    400: {"description": "The password is wrong (code wrong_password) or the code (wrong_code)"}
}
_NOT_ENABLED: dict[int | str, dict[str, Any]] = {
    409: {"description": "Two-step login is off (code mfa_not_enabled)"}
}


def _wrong_password() -> ApiError:
    return ApiError(400, "The password is incorrect", code="wrong_password")


def _wrong_code(attempts_left: int | None = None) -> ApiError:
    details = None if attempts_left is None else {"attempts_left": attempts_left}
    return ApiError(400, "The code is incorrect or was already used", details, code="wrong_code")


def _not_enabled() -> ApiError:
    return ApiError(409, "Two-step login is not turned on", code="mfa_not_enabled")


def _unavailable() -> ApiError:
    return ApiError(
        503,
        "Codes of the authenticator app cannot be checked on this server right now."
        " Use a backup code, a passkey or Google.",
        code="mfa_unavailable",
    )


_UNAVAILABLE: dict[int | str, dict[str, Any]] = {
    503: {
        "description": (
            "The server cannot read the app's secret: CREDENTIALS_ENCRYPTION_KEY is missing"
            " or changed (code mfa_unavailable). Nothing is counted."
        )
    }
}


def _session_ended() -> ApiError:
    return ApiError(401, "Invalid or expired token")


def _confirm_limits(user: User, data: MfaConfirm) -> tuple[rate_limit.Rule, str]:
    """A password counts as a guess at it, as a password change does
    (#236); a code against the user's own limit of codes."""
    rule = (
        rate_limit.password_change_per_user()
        if data.password is not None
        else rate_limit.mfa_code_per_user()
    )
    return rule, str(user.id)


@router.get("", response_model=MfaStatus)
async def mfa_status(
    user: User = Depends(get_current_user), session: AsyncSession = Depends(get_session)
):
    """Whether two-step login is on (#210) and how many backup codes are left."""
    state = await service.status(session, user.id)
    return MfaStatus(
        available=bool(settings.CREDENTIALS_ENCRYPTION_KEY),
        enabled=state.enabled,
        enabled_at=state.enabled_at,
        backup_codes_left=state.backup_codes_left,
    )


@router.post(
    "/setup",
    response_model=MfaSetup,
    responses={
        **_WRONG_PASSWORD,
        409: {
            "description": (
                "Two-step login is on already (code mfa_enabled), or the user has no"
                " password, signing in with Google only (code no_password)"
            )
        },
        503: {"description": "This server cannot keep the secret (code mfa_unavailable)"},
        **rate_limit.TOO_MANY_REQUESTS,
    },
)
async def start_setup(
    data: MfaSetupStart,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
):
    """Start setting up an authenticator app (#210): a new secret, as text
    and as the otpauth:// address for its QR code. Takes the password, so a
    stolen token alone cannot set up the thief's app; counted as a password
    change (#236). Nothing changes at login until POST /auth/mfa/enable."""
    limit = (rate_limit.password_change_per_user(), str(user.id))
    await rate_limit.hit(limit)
    try:
        setup = await service.start_setup(session, user, data.password)
    except service.Unavailable as e:
        raise ApiError(
            503, "This server cannot set up two-step login", code="mfa_unavailable"
        ) from e
    except service.NoPassword as e:
        raise ApiError(409, "Set a password first", code="no_password") from e
    except service.WrongPassword as e:
        raise _wrong_password() from e
    except service.AlreadyEnabled as e:
        raise ApiError(409, "Two-step login is on already", code="mfa_enabled") from e
    except service.SessionEnded as e:
        raise _session_ended() from e
    await session.commit()
    await rate_limit.clear(limit)
    return MfaSetup(secret=setup.secret, otpauth_uri=setup.otpauth_uri)


@router.post(
    "/enable",
    response_model=BackupCodes,
    responses={
        400: {
            "description": (
                "The code is wrong (code wrong_code), or no setup is under way: none"
                " started, or it expired (code mfa_setup_expired)"
            )
        },
        409: {"description": "Two-step login is on already (code mfa_enabled)"},
        **rate_limit.TOO_MANY_REQUESTS,
    },
)
async def enable(
    data: MfaEnable,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
):
    """Turn two-step login on with a code the app shows (#210). The answer
    holds the backup codes, shown this once. The owner gets an email."""
    await rate_limit.hit((rate_limit.mfa_code_per_user(), str(user.id)))
    try:
        codes = await service.enable(session, user, data.code)
    except service.NoSetup as e:
        raise ApiError(400, "The setup has expired: start again", code="mfa_setup_expired") from e
    except service.AlreadyEnabled as e:
        raise ApiError(409, "Two-step login is on already", code="mfa_enabled") from e
    except service.WrongCode as e:
        raise _wrong_code() from e
    except service.SessionEnded as e:
        raise _session_ended() from e
    await session.commit()
    return BackupCodes(backup_codes=codes)


@router.post(
    "/backup-codes",
    response_model=BackupCodes,
    responses={
        **_WRONG_PASSWORD,
        **_NOT_ENABLED,
        **_UNAVAILABLE,
        **rate_limit.TOO_MANY_REQUESTS,
    },
)
async def new_backup_codes(
    data: MfaConfirm,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
):
    """New backup codes (#210), confirmed with the password or a code; the
    old ones stop working."""
    limit = _confirm_limits(user, data)
    await rate_limit.hit(limit)
    try:
        codes = await service.new_backup_codes(
            session, user, password=data.password, code=data.code
        )
    except service.NotEnabled as e:
        raise _not_enabled() from e
    except service.WrongPassword as e:
        raise _wrong_password() from e
    except service.WrongCode as e:
        await session.commit()  # the wrong code counts (#210)
        raise _wrong_code() from e
    except service.TooManyFailures as e:
        raise rate_limit.RateLimited(e.retry_after) from e
    except service.Unavailable as e:
        raise _unavailable() from e
    await session.commit()
    await rate_limit.clear(limit)
    return BackupCodes(backup_codes=codes)


@router.post(
    "/disable",
    status_code=204,
    response_class=Response,
    responses={
        **_WRONG_PASSWORD,
        **_NOT_ENABLED,
        **_UNAVAILABLE,
        **rate_limit.TOO_MANY_REQUESTS,
    },
)
async def disable(
    data: MfaConfirm,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
):
    """Turn two-step login off (#210), confirmed with the password or a
    code, a backup code too. The owner gets an email."""
    limit = _confirm_limits(user, data)
    await rate_limit.hit(limit)
    try:
        await service.disable(session, user, password=data.password, code=data.code)
    except service.NotEnabled as e:
        raise _not_enabled() from e
    except service.WrongPassword as e:
        raise _wrong_password() from e
    except service.WrongCode as e:
        await session.commit()  # the wrong code counts (#210)
        raise _wrong_code() from e
    except service.TooManyFailures as e:
        raise rate_limit.RateLimited(e.retry_after) from e
    except service.Unavailable as e:
        raise _unavailable() from e
    await session.commit()
    await rate_limit.clear(limit)


@router.post(
    "/verify",
    response_model=Token,
    responses={
        400: {
            "description": (
                "The code is wrong or used (code wrong_code, details.attempts_left), or"
                " the pending login is unknown, expired or out of attempts: log in"
                " again (code mfa_login_expired)"
            )
        },
        **_UNAVAILABLE,
        **rate_limit.TOO_MANY_REQUESTS,
    },
)
async def verify(data: MfaVerify, request: Request, session: AsyncSession = Depends(get_session)):
    """The second step of a login (#210): the mfa_token of the login's
    answer and a code of the app, or a backup code. A pending login takes
    a few wrong codes, and a user a few more over all their pending logins
    within a window, counted in the database; each attempt also counts
    against the client address's login limit (#236). Only now does the
    login count as a success: the count of the email at this address starts
    again and the address is remembered as the owner's (#328)."""
    ip = rate_limit.client_ip(request)
    await rate_limit.hit((rate_limit.login_per_ip(), ip))
    try:
        user, access_token = await service.finish_login(session, data.mfa_token, data.code)
    except service.WrongCode as e:
        await session.commit()  # the attempt counts
        raise _wrong_code(e.attempts_left) from e
    except service.InvalidLogin as e:
        await session.commit()
        raise ApiError(
            400, "This login has expired. Log in again.", code="mfa_login_expired"
        ) from e
    except service.TooManyFailures as e:
        raise rate_limit.RateLimited(e.retry_after) from e
    except service.Unavailable as e:
        raise _unavailable() from e
    await session.commit()
    pair = f"{user.email.lower()} {ip}"
    await rate_limit.clear(
        (rate_limit.login_per_email_and_ip(), pair),
        remember=(rate_limit.login_known_pair(), pair),
    )
    return Token(access_token=access_token)
