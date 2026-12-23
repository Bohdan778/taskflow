from typing import Annotated, Any

from fastapi import APIRouter, Body, Depends, HTTPException, Request, Response
from sqlalchemy.ext.asyncio import AsyncSession

from app.core import rate_limit
from app.core.config import settings
from app.core.database import get_session
from app.core.dependencies import get_current_user
from app.core.errors import ApiError
from app.modules.auth.schemas import Token
from app.modules.google_login import service
from app.modules.google_login.models import GoogleLogin
from app.modules.google_login.schemas import (
    GoogleAccountRead,
    GoogleLoginStatus,
    GoogleSignInCallback,
    GoogleStart,
    SignInMethods,
)
from app.modules.mfa import confirmation
from app.modules.mfa.schemas import MfaNewWayIn
from app.modules.passkeys import service as passkeys
from app.modules.passkeys.schemas import PasskeyRead
from app.modules.users.models import User

router = APIRouter(prefix="/auth", tags=["auth"])

_NOT_CONFIGURED: dict[int | str, dict[str, Any]] = {
    503: {"description": "This server has no Google client configured"}
}
_EXPIRED = {
    "description": (
        "The sign-in expired, was already used, or was started in another browser"
        " or by another user (error code invalid_google_sign_in); Google's ID token"
        " is not one made for this sign-in (error code invalid_google_token)"
    )
}
_GOOGLE_DOWN = {"description": "Google did not answer as expected"}


def _require_google() -> None:
    if not settings.google_enabled:
        raise HTTPException(status_code=503, detail="Google sign-in is not configured")


def _expired() -> ApiError:
    return ApiError(
        400,
        "This Google sign-in has expired or was already used. Try again.",
        code="invalid_google_sign_in",
    )


def _token_refused() -> ApiError:
    return ApiError(
        400,
        "Google's answer could not be verified. Try again.",
        code="invalid_google_token",
    )


def _google_down() -> HTTPException:
    return HTTPException(status_code=502, detail="Google did not answer as expected. Try again.")


async def _methods(session: AsyncSession, user: User, login: GoogleLogin | None) -> SignInMethods:
    return SignInMethods(
        password=user.password_hash is not None,
        google=GoogleAccountRead(email=login.email, linked_at=login.linked_at) if login else None,
        google_available=settings.google_enabled,
        passkeys=[
            PasskeyRead.model_validate(p) for p in await passkeys.list_passkeys(session, user.id)
        ],
    )


@router.get("/google/status", response_model=GoogleLoginStatus)
async def google_login_status():
    """Whether this server signs in with Google (#209): without it the app
    shows no Google button."""
    return GoogleLoginStatus(enabled=settings.google_enabled)


@router.post(
    "/google/authorize",
    response_model=GoogleStart,
    responses={**_NOT_CONFIGURED, **rate_limit.TOO_MANY_REQUESTS},
)
async def authorize_google_login(request: Request):
    """Start signing in, or up, with Google (#209): Google's page and the
    binding this browser keeps for the callback. Google sends the browser
    back to GOOGLE_LOGIN_REDIRECT_URI within 10 minutes. Counts against the
    client address's login limit, as a password login does (#236)."""
    _require_google()
    await rate_limit.hit((rate_limit.login_per_ip(), rate_limit.client_ip(request)))
    started = service.start(service.LOGIN)
    return GoogleStart(url=started.url, binding=started.binding)


@router.post(
    "/google/callback",
    response_model=Token,
    responses={
        400: _EXPIRED,
        409: {
            "description": (
                "An account has this email but never confirmed it (code"
                " account_not_confirmed), or signs in with another Google account"
                " (code google_mismatch), or removed Google sign-in, which only"
                " Settings adds again (code google_removed), or has an email Google is"
                " not the authority for (code google_link_from_settings); Google gave no email it"
                " says the account owns (code google_email_unverified)"
            )
        },
        502: _GOOGLE_DOWN,
        **_NOT_CONFIGURED,
        **rate_limit.TOO_MANY_REQUESTS,
    },
)
async def finish_google_login(
    payload: GoogleSignInCallback, request: Request, session: AsyncSession = Depends(get_session)
):
    """Finish signing in with the code and the state Google sent the browser
    back with, and the binding this browser kept (#209). The same token as a
    password login. A new Google account whose email has no TaskFlow account
    signs up; one whose email has an account confirmed with TaskFlow (#208)
    is linked to it, and its owner gets an email. Counts against the client
    address's login limit too: one state could otherwise be sent with any
    number of made-up codes, each a request to Google (#236)."""
    _require_google()
    await rate_limit.hit((rate_limit.login_per_ip(), rate_limit.client_ip(request)))
    try:
        access_token = await service.sign_in(
            session, code=payload.code, state=payload.state, binding=payload.binding
        )
    except (service.InvalidState, service.CodeRefused) as exc:
        raise _expired() from exc
    except service.GoogleEmailUnusable as exc:
        raise ApiError(
            409,
            "Google did not confirm an email for this account, so TaskFlow cannot"
            " sign you in with it. Use another Google account or register with a password.",
            code="google_email_unverified",
        ) from exc
    except service.AccountNotConfirmed as exc:
        raise ApiError(
            409,
            "An account with this email already exists, but its email was never confirmed."
            " Log in with the password, then add Google in Settings.",
            code="account_not_confirmed",
        ) from exc
    except service.LinkFromSettings as exc:
        raise ApiError(
            409,
            "An account with this email already exists. Log in with the password,"
            " then add Google in Settings.",
            code="google_link_from_settings",
        ) from exc
    except service.GoogleRemoved as exc:
        raise ApiError(
            409,
            "Google sign-in was removed from the account with this email."
            " Log in with the password, then add Google again in Settings.",
            code="google_removed",
        ) from exc
    except service.AccountHasOtherGoogle as exc:
        raise ApiError(
            409,
            "The account with this email signs in with another Google account.",
            code="google_mismatch",
        ) from exc
    except service.InvalidIdToken as exc:
        raise _token_refused() from exc
    except service.GoogleError as exc:
        raise _google_down() from exc
    await session.commit()
    return Token(access_token=access_token)


@router.get("/sign-in-methods", response_model=SignInMethods)
async def read_sign_in_methods(
    user: User = Depends(get_current_user), session: AsyncSession = Depends(get_session)
):
    """Whether the user has a password, the Google account that signs them
    in, if any (#209), and their passkeys (#211)."""
    return await _methods(session, user, await service.get(session, user.id))


@router.post(
    "/google/link/authorize",
    response_model=GoogleStart,
    responses={
        **confirmation.NEW_WAY_IN,
        503: {
            "description": (
                "This server has no Google client configured, or cannot read the app's"
                " secret to check a code (code mfa_unavailable)"
            )
        },
    },
)
async def authorize_google_link(
    data: Annotated[MfaNewWayIn | None, Body()] = None,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
):
    """From Settings: start adding a Google account to sign in with (#209).
    Google returns to the same page as a sign-in. Counts against the user's
    limit for connecting Google, the calendar's too (#236). With two-step
    login on, takes the password or a code (#395): Google signs in without
    the code, so a stolen token alone must not add the thief's account."""
    _require_google()
    await rate_limit.hit((rate_limit.google_per_user(), str(user.id)))
    await confirmation.confirm_new_way_in(session, user, data)
    await session.commit()  # a backup code that confirmed is used up
    started = service.start(service.LINK, user.id)
    return GoogleStart(url=started.url, binding=started.binding)


@router.post(
    "/google/link/callback",
    response_model=SignInMethods,
    responses={
        400: _EXPIRED,
        409: {
            "description": (
                "This Google account signs in to another user (code google_taken),"
                " or this user has a Google account already (code google_already_linked)"
            )
        },
        502: _GOOGLE_DOWN,
        **_NOT_CONFIGURED,
    },
)
async def finish_google_link(
    payload: GoogleSignInCallback,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
):
    """Finish adding the Google account: only the user who started, in the
    same browser, and once. The owner gets an email about it."""
    _require_google()
    try:
        login = await service.link(
            session,
            user,
            code=payload.code,
            state=payload.state,
            binding=payload.binding,
            token_version=user.token_version,
        )
    except service.SessionEnded as exc:
        # The same 401 as a token get_current_user turns away (#313).
        raise HTTPException(status_code=401, detail="Invalid or expired token") from exc
    except (service.InvalidState, service.CodeRefused) as exc:
        raise _expired() from exc
    except service.GoogleTaken as exc:
        raise ApiError(
            409,
            "This Google account already signs in to another TaskFlow account.",
            code="google_taken",
        ) from exc
    except service.AlreadyLinked as exc:
        raise ApiError(
            409,
            "Your account already signs in with a Google account. Remove it first.",
            code="google_already_linked",
        ) from exc
    except service.InvalidIdToken as exc:
        raise _token_refused() from exc
    except service.GoogleError as exc:
        raise _google_down() from exc
    await session.commit()
    return await _methods(session, user, login)


@router.delete(
    "/google/link",
    status_code=204,
    response_class=Response,
    responses={
        409: {
            "description": (
                "The user has no password and no passkey: set or add one first"
                " (code last_sign_in_method)"
            )
        }
    },
)
async def unlink_google(
    user: User = Depends(get_current_user), session: AsyncSession = Depends(get_session)
):
    """Stop the Google account from signing in (#209); nothing to do when
    none is linked. Refused while the user has no password and no passkey
    (#211), so the account keeps a way in."""
    try:
        await service.unlink(session, user)
    except service.LastSignInMethod as exc:
        raise ApiError(
            409,
            "Set a password or add a passkey first: without Google you could not sign in.",
            code="last_sign_in_method",
        ) from exc
    await session.commit()
