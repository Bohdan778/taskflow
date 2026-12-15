from fastapi import APIRouter, Depends, HTTPException, Request
from sqlalchemy.ext.asyncio import AsyncSession

from app.core import rate_limit
from app.core.database import get_session
from app.modules.auth import service as auth_service
from app.modules.auth.schemas import Token, UserCreate, UserLogin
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
    """Limited per client address and per email (#236). Both count before
    the password is checked, so parallel guesses cannot slip past the limit,
    and a successful login starts the email's count again. Once the email's
    limit is reached even the right password waits, and an unknown email is
    counted the same way, so the 429 does not tell whether it is registered."""
    await rate_limit.hit(
        (rate_limit.login_per_ip(), rate_limit.client_ip(request)),
        (rate_limit.login_per_email(), data.email),
    )
    try:
        access_token = await auth_service.login(session, data.email, data.password)
    except auth_service.InvalidCredentials as e:
        raise HTTPException(status_code=401, detail="Invalid email or password") from e
    await rate_limit.clear(rate_limit.login_per_email(), data.email)
    return Token(access_token=access_token)
