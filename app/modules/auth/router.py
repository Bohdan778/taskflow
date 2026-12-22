from fastapi import APIRouter, Depends, HTTPException, Request, Response
from sqlalchemy.ext.asyncio import AsyncSession

from app.core import rate_limit
from app.core.config import settings
from app.core.database import get_session
from app.core.dependencies import CurrentSession, get_current_session, get_current_user
from app.core.errors import ApiError
from app.modules.auth import service as auth_service
from app.modules.auth.schemas import (
    PasswordChange,
    TelegramLogin,
    Token,
    UserCreate,
    UserLogin,
)
from app.modules.users.models import User
from app.modules.users.schemas import UserRead

router = APIRouter(prefix="/auth", tags=["auth"])


@router.post(
    "/register",
    response_model=UserRead,
    status_code=201,
    responses=rate_limit.TOO_MANY_REQUESTS,
)
async def register(
    data: UserCreate, request: Request, session: AsyncSession = Depends(get_session)
):
    """Every attempt counts against the client address's limit (#236)."""
    await rate_limit.hit((rate_limit.register_per_ip(), rate_limit.client_ip(request)))
    try:
        user = await auth_service.register(session, data.email, data.password)
    except auth_service.EmailTaken as e:
        raise HTTPException(status_code=409, detail="Email already registered") from e
    await session.commit()
    await session.refresh(user)
    return user


@router.post("/login", response_model=Token, responses=rate_limit.TOO_MANY_REQUESTS)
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
    it is registered."""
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
        access_token = await auth_service.login(session, data.email, data.password)
    except auth_service.InvalidCredentials as e:
        raise HTTPException(status_code=401, detail="Invalid email or password") from e
    await session.commit()  # a hash made again with the current parameters (#328)
    await rate_limit.clear(
        (rate_limit.login_per_email_and_ip(), pair),
        remember=(rate_limit.login_known_pair(), pair),
    )
    return Token(access_token=access_token)


@router.post(
    "/telegram",
    response_model=Token,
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
    address's login limit, the password login's too (#236)."""
    if not settings.telegram_enabled:
        raise HTTPException(status_code=503, detail="Telegram bot is not configured")
    await rate_limit.hit((rate_limit.login_per_ip(), rate_limit.client_ip(request)))
    try:
        access_token = await auth_service.telegram_login(session, data.init_data)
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
    return Token(access_token=access_token)


@router.post(
    "/change-password",
    response_model=Token,
    responses={
        400: {"description": "The current password is wrong (error code wrong_password)"},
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
    disconnected too (#313). The answer is a new token for this
    device. A wrong current password is a 400, not a 401: the token itself
    is fine. Attempts are limited per user from all devices and addresses
    (#236), counted before the password is checked, and a success starts the
    count again."""
    limit = (rate_limit.password_change_per_user(), str(user.id))
    await rate_limit.hit(limit)
    try:
        access_token, google = await auth_service.change_password(
            session, user, data.current_password, data.new_password
        )
    except auth_service.WrongPassword as e:
        raise ApiError(400, "Current password is incorrect", code="wrong_password") from e
    except auth_service.SessionEnded as e:
        raise _session_ended() from e
    await session.commit()
    await rate_limit.clear(limit)
    await auth_service.give_up_google(session, user.id, google)
    return Token(access_token=access_token)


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
    stops working (#237), and Telegram and Google Calendar are disconnected
    (#313). The password stays and logs in again."""
    try:
        google = await auth_service.logout_everywhere(session, user)
    except auth_service.SessionEnded as e:
        raise _session_ended() from e
    await session.commit()
    await auth_service.give_up_google(session, user.id, google)


def _session_ended() -> HTTPException:
    """The same 401 as a token that get_current_user turns away (#237)."""
    return HTTPException(status_code=401, detail="Invalid or expired token")
