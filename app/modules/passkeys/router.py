from typing import Annotated, Any

from fastapi import APIRouter, Body, Depends, Request, Response
from sqlalchemy.ext.asyncio import AsyncSession

from app.core import rate_limit
from app.core.database import get_session
from app.core.dependencies import get_current_user
from app.core.errors import ApiError
from app.modules.auth.schemas import Token
from app.modules.mfa import confirmation
from app.modules.mfa.schemas import MfaNewWayIn
from app.modules.passkeys import service
from app.modules.passkeys.schemas import (
    PasskeyLogin,
    PasskeyRead,
    PasskeyRegistration,
    PasskeyStart,
)
from app.modules.users.models import User
from app.schemas.common import PathId

router = APIRouter(prefix="/auth/passkeys", tags=["auth"])

_INVALID_CEREMONY = (
    "The ceremony expired, was already used, or is another user's (code"
    " invalid_passkey_ceremony): start again"
)
_REFUSED = (
    "The passkey's answer does not hold up: not signed by it, made on another"
    " site, or without verifying the user (code passkey_refused)"
)
_NOT_FOUND: dict[int | str, dict[str, Any]] = {
    404: {"description": "The user has no passkey with this id"}
}


def _invalid_ceremony() -> ApiError:
    return ApiError(
        400,
        "This passkey request has expired or was already used. Try again.",
        code="invalid_passkey_ceremony",
    )


def _refused() -> ApiError:
    return ApiError(400, "The passkey could not be verified. Try again.", code="passkey_refused")


def _not_found() -> ApiError:
    return ApiError(404, "Passkey not found")


@router.get("", response_model=list[PasskeyRead])
async def list_passkeys(
    user: User = Depends(get_current_user), session: AsyncSession = Depends(get_session)
):
    """The user's passkeys, oldest first (#211)."""
    return await service.list_passkeys(session, user.id)


@router.post(
    "/register/options",
    response_model=PasskeyStart,
    responses={
        **confirmation.NEW_WAY_IN,
        409: {"description": "The user has the most passkeys allowed (code too_many_passkeys)"},
    },
)
async def start_registration(
    data: Annotated[MfaNewWayIn | None, Body()] = None,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
):
    """Start adding a passkey (#211): the options for
    navigator.credentials.create and the ceremony to bring back within 5
    minutes. Counts against the user's limit for adding passkeys. With
    two-step login on, takes the password or a code (#395): a passkey signs
    in without the code, so a stolen token alone must not add one."""
    await rate_limit.hit((rate_limit.passkey_register_per_user(), str(user.id)))
    try:
        await service.check_room(session, user.id)
        await confirmation.confirm_new_way_in(session, user, data)
        started = await service.start_registration(session, user)
    except service.TooManyPasskeys as exc:
        raise _too_many() from exc
    await session.commit()
    return PasskeyStart(ceremony=started.ceremony, options=started.options)


def _too_many() -> ApiError:
    return ApiError(
        409,
        f"You have {service.MAX_PASSKEYS} passkeys, the most allowed. Remove one first.",
        code="too_many_passkeys",
    )


@router.post(
    "/register",
    response_model=PasskeyRead,
    status_code=201,
    responses={
        400: {"description": f"{_INVALID_CEREMONY}; {_REFUSED}"},
        409: {
            "description": (
                "This passkey was added already (code passkey_taken), or the user"
                " has the most passkeys allowed (code too_many_passkeys)"
            )
        },
    },
)
async def finish_registration(
    payload: PasskeyRegistration,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
):
    """Add the passkey the browser made for the ceremony (#211): only for
    the user who started it, once, and while their session lasts. The owner
    gets an email about it."""
    token_version = user.token_version
    try:
        passkey = await service.finish_registration(
            session,
            user,
            ceremony=payload.ceremony,
            credential=payload.credential,
            name=payload.name,
            token_version=token_version,
        )
    except service.SessionEnded as exc:
        # The same 401 as a token get_current_user turns away (#313).
        raise ApiError(401, "Invalid or expired token") from exc
    except service.CeremonyInvalid as exc:
        raise _invalid_ceremony() from exc
    except service.PasskeyRefused as exc:
        raise _refused() from exc
    except service.PasskeyTaken as exc:
        raise ApiError(
            409, "This passkey is already added to an account.", code="passkey_taken"
        ) from exc
    except service.TooManyPasskeys as exc:
        raise _too_many() from exc
    await session.commit()
    return passkey


@router.post(
    "/login/options",
    response_model=PasskeyStart,
    responses=rate_limit.TOO_MANY_REQUESTS,
)
async def start_login(request: Request, session: AsyncSession = Depends(get_session)):
    """Start signing in with a passkey (#211): the options for
    navigator.credentials.get, for any passkey of this site, and the
    ceremony to bring back within 5 minutes. The login page asks for them
    when it opens, so that the browser offers passkeys in the email field.
    Counts against the client address's limit for starting passkey
    ceremonies."""
    await rate_limit.hit((rate_limit.passkey_start_per_ip(), rate_limit.client_ip(request)))
    started = await service.start_login(session)
    await session.commit()
    return PasskeyStart(ceremony=started.ceremony, options=started.options)


@router.post(
    "/login",
    response_model=Token,
    responses={
        400: {"description": f"{_INVALID_CEREMONY}; {_REFUSED}"},
        401: {
            "description": (
                "No account has this passkey: it was removed, or added on another"
                " site (code unknown_passkey)"
            )
        },
        **rate_limit.TOO_MANY_REQUESTS,
    },
)
async def finish_login(
    payload: PasskeyLogin, request: Request, session: AsyncSession = Depends(get_session)
):
    """Sign in with the passkey that answered the ceremony (#211): the same
    token as a password login. The user was verified on the device, so it
    counts as two factors. Counts against the client address's login limit,
    as a password login does (#236)."""
    await rate_limit.hit((rate_limit.login_per_ip(), rate_limit.client_ip(request)))
    try:
        access_token = await service.finish_login(
            session, ceremony=payload.ceremony, credential=payload.credential
        )
    except service.CeremonyInvalid as exc:
        raise _invalid_ceremony() from exc
    except service.UnknownPasskey as exc:
        raise ApiError(
            401,
            "This passkey does not sign in to any TaskFlow account. It may have been removed.",
            code="unknown_passkey",
        ) from exc
    except service.PasskeyRefused as exc:
        raise _refused() from exc
    await session.commit()
    return Token(access_token=access_token)


@router.delete(
    "/{passkey_id}",
    status_code=204,
    response_class=Response,
    responses={
        **_NOT_FOUND,
        409: {
            "description": (
                "It is the user's only way in: no password, Google sign-in or other"
                " passkey (code last_sign_in_method)"
            )
        },
    },
)
async def remove_passkey(
    passkey_id: PathId,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
):
    """Stop the passkey from signing in (#211). Refused while it is the
    user's only way in. The passkey stays in the user's password manager or
    key, which only they can delete there."""
    try:
        await service.remove(session, user, passkey_id)
    except service.NotFound as exc:
        raise _not_found() from exc
    except service.LastSignInMethod as exc:
        raise ApiError(
            409,
            "This passkey is your only way to sign in. Set a password or add another"
            " sign-in method first.",
            code="last_sign_in_method",
        ) from exc
    await session.commit()
