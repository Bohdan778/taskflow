from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from sqlalchemy.ext.asyncio import AsyncSession

from app.core import rate_limit
from app.core.config import settings
from app.core.database import get_session
from app.core.dependencies import CurrentSession, get_current_session, get_current_user
from app.core.errors import ApiError
from app.modules.auth import service as auth_service
from app.modules.auth.schemas import (
    EmailVerification,
    MailStatus,
    PasswordChange,
    PasswordReset,
    PasswordResetRequest,
    PasswordSet,
    TelegramLogin,
    Token,
    UserCreate,
    UserLogin,
)
from app.modules.mfa.schemas import MfaRequired
from app.modules.users.models import User
from app.modules.users.schemas import UserRead

router = APIRouter(prefix="/auth", tags=["auth"])

WEAK_PASSWORD = {
    "description": (
        "Validation failed. A new password that is common, has leaked or holds"
        " the email (#207) has error code weak_password, and its detail's type"
        " is password_common, password_breached or password_contains_email"
    ),
    "content": {
        "application/json": {"schema": {"$ref": "#/components/schemas/HTTPValidationError"}}
    },
}


@router.post(
    "/register",
    response_model=UserRead,
    status_code=201,
    responses={422: WEAK_PASSWORD, **rate_limit.TOO_MANY_REQUESTS},
)
async def register(
    data: UserCreate, request: Request, session: AsyncSession = Depends(get_session)
):
    """Every attempt counts against the client address's limit (#236). A
    common or leaked password, or one holding the email, is refused (#207).
    The worker then sends an email whose link confirms the address (#208)."""
    await rate_limit.hit((rate_limit.register_per_ip(), rate_limit.client_ip(request)))
    try:
        user = await auth_service.register(session, data.email, data.password)
    except auth_service.WeakPassword as e:
        raise _weak_password("password", e) from e
    except auth_service.EmailTaken as e:
        raise HTTPException(status_code=409, detail="Email already registered") from e
    await session.commit()
    await session.refresh(user)
    return user


@router.post("/login", response_model=Token | MfaRequired, responses=rate_limit.TOO_MANY_REQUESTS)
async def login(data: UserLogin, request: Request, session: AsyncSession = Depends(get_session)):
    """Limited per email from the client's address, per email from all
    addresses (higher, against guessing spread over addresses) and per
    address (#236). All count before the password is checked, so parallel
    guesses cannot slip past a limit, and a successful login starts the
    count of the email at this address again. A stranger's wrong passwords
    from elsewhere stop them, not the owner: the limit of all addresses does
    not apply from an address this email logged in from within
    RATE_LIMIT_LOGIN_KNOWN_DAYS (#328), so the owner's logins need not start
    that count again, and strangers' guesses keep counting through the
    window. Once a limit is reached even the right password waits, and an
    unknown email is counted the same way, so the 429 does not tell whether
    it is registered. A user with two-step login on (#210) gets no token
    yet but an mfa_token for POST /auth/mfa/verify, and the login counts as
    a success only there."""
    ip = rate_limit.client_ip(request)
    pair = f"{data.email} {ip}"
    await rate_limit.hit(
        (rate_limit.login_per_ip(), ip),
        (rate_limit.login_per_email_and_ip(), pair),
        (rate_limit.login_per_email(), data.email),
        # The owner at an address they logged in from before is not held by
        # the limit of all addresses, which strangers can fill (#328).
        waive={rate_limit.login_per_email(): (rate_limit.login_known_pair(), pair)},
    )
    try:
        result = await auth_service.login(session, data.email, data.password)
    except auth_service.InvalidCredentials as e:
        raise HTTPException(status_code=401, detail="Invalid email or password") from e
    await session.commit()  # a hash made again with the current parameters (#328)
    if isinstance(result, auth_service.MfaPending):
        return _mfa_required(result)
    await rate_limit.clear(
        (rate_limit.login_per_email_and_ip(), pair),
        remember=(rate_limit.login_known_pair(), pair),
    )
    return Token(access_token=result)


def _mfa_required(pending: auth_service.MfaPending) -> MfaRequired:
    return MfaRequired(
        mfa_token=pending.token, expires_in=pending.expires_in, telegram=pending.telegram
    )


@router.post(
    "/telegram",
    response_model=Token | MfaRequired,
    responses={
        401: {"description": "initData is not Telegram's or too old (code invalid_init_data)"},
        403: {"description": "This Telegram is linked to no account (code telegram_not_linked)"},
        503: {"description": "This server has no Telegram bot configured"},
        **rate_limit.TOO_MANY_REQUESTS,
    },
)
async def telegram_login(
    data: TelegramLogin, request: Request, session: AsyncSession = Depends(get_session)
):
    """Sign in from the Telegram Mini App (#204) with its initData, which
    Telegram signs with the bot's token, made at most
    TELEGRAM_INIT_DATA_MAX_AGE_MINUTES ago. The account is the one linked to
    that Telegram in Settings. Every attempt counts against the client
    address's login limit, the password login's too (#236). A user with
    two-step login on (#210) gets an mfa_token, as at the password login."""
    if not settings.telegram_enabled:
        raise HTTPException(status_code=503, detail="Telegram bot is not configured")
    await rate_limit.hit((rate_limit.login_per_ip(), rate_limit.client_ip(request)))
    try:
        result = await auth_service.telegram_login(session, data.init_data)
    except auth_service.InvalidInitData as e:
        raise ApiError(
            401, "Telegram sign-in data is invalid or expired", code="invalid_init_data"
        ) from e
    except auth_service.TelegramNotLinked as e:
        raise ApiError(
            403,
            "This Telegram account is not linked to TaskFlow. Link it in Settings → Telegram.",
            code="telegram_not_linked",
        ) from e
    if isinstance(result, auth_service.MfaPending):
        await session.commit()
        return _mfa_required(result)
    return Token(access_token=result)


@router.post(
    "/change-password",
    response_model=Token,
    responses={
        400: {"description": "The current password is wrong (error code wrong_password)"},
        409: {
            "description": (
                "The user signs in with Google only: set a password instead (code no_password)"
            )
        },
        422: WEAK_PASSWORD,
        **rate_limit.TOO_MANY_REQUESTS,
    },
)
async def change_password(
    data: PasswordChange,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
):
    """Set a new password, given the current one, and end every session of
    the user, on every device (#237); Telegram and Google Calendar are
    disconnected too (#313), and the AI provider keys forgotten (#33). The
    answer is a new token for this device. A wrong current password is a
    400, not a 401: the token itself is fine. Attempts are limited per user
    from all devices and addresses (#236), counted before the password is
    checked, and a success starts the count again. The new password follows
    the rules of registration (#207), judged once the current password is
    right; a refused one starts the count again too, as the current password
    was right."""
    limit = (rate_limit.password_change_per_user(), str(user.id))
    await rate_limit.hit(limit)
    try:
        access_token, google = await auth_service.change_password(
            session, user, data.current_password, data.new_password
        )
    except auth_service.WrongPassword as e:
        raise ApiError(400, "Current password is incorrect", code="wrong_password") from e
    except auth_service.NoPassword as e:
        raise ApiError(
            409, "This account has no password yet: set one instead", code="no_password"
        ) from e
    except auth_service.WeakPassword as e:
        # The current password was right: no guess at it, so the count
        # starts again, as after a success, and a few refused new passwords
        # do not lock the user out of changing it (#207).
        await rate_limit.clear(limit)
        raise _weak_password("new_password", e) from e
    except auth_service.SessionEnded as e:
        raise _session_ended() from e
    await session.commit()
    await rate_limit.clear(limit)
    await auth_service.give_up_google(session, user.id, google)
    return Token(access_token=access_token)


@router.post(
    "/set-password",
    status_code=204,
    response_class=Response,
    responses={
        409: {"description": "The user has a password already: change it (code has_password)"},
        422: WEAK_PASSWORD,
        **rate_limit.TOO_MANY_REQUESTS,
    },
)
async def set_password(
    data: PasswordSet,
    user: User = Depends(get_current_user),
    session: AsyncSession = Depends(get_session),
):
    """Give a password to a user who signs in with Google only (#209), so
    that they can log in with the email too, and remove Google later. The
    rules of registration apply (#207). Sessions stay; the owner gets an
    email about it. Limited per user as a password change (#236)."""
    await rate_limit.hit((rate_limit.password_change_per_user(), str(user.id)))
    try:
        await auth_service.set_password(session, user, data.new_password)
    except auth_service.HasPassword as e:
        raise ApiError(
            409, "This account has a password already: change it instead", code="has_password"
        ) from e
    except auth_service.SessionEnded as e:
        raise _session_ended() from e
    except auth_service.WeakPassword as e:
        raise _weak_password("new_password", e) from e
    await session.commit()


@router.post("/logout", status_code=204, response_class=Response)
async def logout(
    current: CurrentSession = Depends(get_current_session),
    session: AsyncSession = Depends(get_session),
):
    """End this session only (#328): the token that calls this stops
    working, while the user's other devices, Telegram and Google Calendar
    stay. Log out everywhere is POST /auth/logout-all."""
    await auth_service.logout(session, current.claims)
    await session.commit()


@router.post("/logout-all", status_code=204, response_class=Response)
async def logout_all(
    user: User = Depends(get_current_user), session: AsyncSession = Depends(get_session)
):
    """End every session of the user, this one too: every token made so far
    stops working (#237), Telegram and Google Calendar are disconnected
    (#313) and the AI provider keys forgotten (#33). The password stays and
    logs in again."""
    try:
        google = await auth_service.logout_everywhere(session, user)
    except auth_service.SessionEnded as e:
        raise _session_ended() from e
    await session.commit()
    await auth_service.give_up_google(session, user.id, google)


INVALID_TOKEN = {
    "description": (
        "The link's token is wrong, used, replaced by a newer email or expired"
        " (error code invalid_token)"
    )
}


MAIL_UNAVAILABLE: dict[int | str, dict[str, Any]] = {
    503: {"description": "This server sends no emails (error code mail_unavailable)"}
}


@router.get("/mail-status", response_model=MailStatus)
async def mail_status():
    """Whether this server sends emails (#208): without them the app offers
    neither Forgot password nor Send again, and does not ask to confirm the
    address."""
    return MailStatus(enabled=settings.mail_enabled)


@router.post(
    "/verify-email", status_code=204, response_class=Response, responses={400: INVALID_TOKEN}
)
async def verify_email(data: EmailVerification, session: AsyncSession = Depends(get_session)):
    """Confirm the address with the token of the confirmation email's link
    (#208). No login needed: the link may open in another browser. A token
    works once; the newest email's link replaces older ones."""
    try:
        await auth_service.verify_email(session, data.token)
    except auth_service.InvalidToken as e:
        raise _invalid_token() from e
    await session.commit()


@router.post(
    "/verify-email/resend",
    status_code=202,
    response_class=Response,
    responses={**rate_limit.TOO_MANY_REQUESTS, **MAIL_UNAVAILABLE},
)
async def resend_verification(
    user: User = Depends(get_current_user), session: AsyncSession = Depends(get_session)
):
    """Send the confirmation email again (#208), limited per user per hour
    and per day. Nothing is sent for an address confirmed already."""
    _require_mail()
    await rate_limit.hit(
        (rate_limit.verify_resend_per_user(), str(user.id)),
        (rate_limit.verify_resend_per_user_per_day(), str(user.id)),
    )
    await auth_service.resend_verification(session, user)
    await session.commit()


@router.post(
    "/forgot-password",
    status_code=202,
    response_class=Response,
    responses={**rate_limit.TOO_MANY_REQUESTS, **MAIL_UNAVAILABLE},
)
async def forgot_password(
    data: PasswordResetRequest, request: Request, session: AsyncSession = Depends(get_session)
):
    """Email a link to set a new password (#208), when an account has this
    email and its address is confirmed. The answer is the same 202 either
    way, so it does not tell who is registered; the limits per email and per
    client address count every request alike, for the same reason. A
    stranger's requests elsewhere do not lock the owner out: as at login
    (#328), the limit per email does not apply from an address this email
    logged in from before."""
    _require_mail()
    ip = rate_limit.client_ip(request)
    await rate_limit.hit(
        (rate_limit.password_reset_per_ip(), ip),
        (rate_limit.password_reset_per_email(), data.email),
        waive={
            rate_limit.password_reset_per_email(): (
                rate_limit.login_known_pair(),
                f"{data.email} {ip}",
            )
        },
    )
    await auth_service.request_password_reset(session, data.email)
    await session.commit()


@router.post(
    "/reset-password",
    status_code=204,
    response_class=Response,
    responses={400: INVALID_TOKEN, 422: WEAK_PASSWORD},
)
async def reset_password(data: PasswordReset, session: AsyncSession = Depends(get_session)):
    """Set a new password with the token of the reset email's link (#208).
    Every session of the user ends, on every device, and Telegram and Google
    Calendar are disconnected, as with a password change (#237, #313); the
    user logs in with the new password. The new password follows the rules
    of registration (#207); a refused one leaves the link working. An email
    tells the owner that the password was changed."""
    try:
        user_id, google = await auth_service.reset_password(session, data.token, data.new_password)
    except auth_service.InvalidToken as e:
        raise _invalid_token() from e
    except auth_service.WeakPassword as e:
        raise _weak_password("new_password", e) from e
    await session.commit()
    await auth_service.give_up_google(session, user_id, google)


def _require_mail() -> None:
    if not settings.mail_enabled:
        raise ApiError(503, "This server does not send emails", code="mail_unavailable")


def _invalid_token() -> ApiError:
    return ApiError(400, "This link is invalid or has expired", code="invalid_token")


def _weak_password(field: str, e: auth_service.WeakPassword) -> ApiError:
    """A 422 shaped like a validation error, so the form shows the message
    beside the field (#207), with a code of its own."""
    detail = {"loc": ["body", field], "msg": e.message, "type": f"password_{e.reason}"}
    return ApiError(422, "The password is not allowed", [detail], code="weak_password")


def _session_ended() -> HTTPException:
    """The same 401 as a token that get_current_user turns away (#237)."""
    return HTTPException(status_code=401, detail="Invalid or expired token")
