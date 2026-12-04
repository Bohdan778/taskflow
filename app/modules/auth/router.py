from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_session
from app.modules.auth import service as auth_service
from app.modules.auth.schemas import Token, UserCreate, UserLogin
from app.modules.users.schemas import UserRead

router = APIRouter(prefix="/auth", tags=["auth"])


@router.post("/register", response_model=UserRead, status_code=201)
async def register(data: UserCreate, session: AsyncSession = Depends(get_session)):
    try:
        user = await auth_service.register(session, data.email, data.password)
    except auth_service.EmailTaken as e:
        raise HTTPException(status_code=409, detail="Email already registered") from e
    await session.commit()
    await session.refresh(user)
    return user


@router.post("/login", response_model=Token)
async def login(data: UserLogin, session: AsyncSession = Depends(get_session)):
    try:
        access_token = await auth_service.login(session, data.email, data.password)
    except auth_service.InvalidCredentials as e:
        raise HTTPException(status_code=401, detail="Invalid email or password") from e
    return Token(access_token=access_token)
