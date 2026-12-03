import re
from datetime import UTC, datetime, timedelta

import jwt
from argon2 import PasswordHasher
from fastapi import Depends, HTTPException
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.database import get_session
from app.models import User
from app.schemas.common import ID_MAX

ph = PasswordHasher()
bearer_scheme = HTTPBearer()
# At most as many digits as ID_MAX, so int() never meets a huge string.
SUB_PATTERN = re.compile(rf"[1-9][0-9]{{0,{len(str(ID_MAX)) - 1}}}")


def create_access_token(user_id: int) -> str:
    expire = datetime.now(UTC) + timedelta(minutes=settings.ACCESS_TOKEN_EXPIRE_MINUTES)
    payload = {"sub": str(user_id), "exp": expire}
    return jwt.encode(payload, settings.SECRET_KEY, algorithm=settings.ALGORITHM)


async def get_current_user(
    credentials: HTTPAuthorizationCredentials = Depends(bearer_scheme),
    session: AsyncSession = Depends(get_session),
) -> User:
    try:
        payload = jwt.decode(
            credentials.credentials,
            settings.SECRET_KEY,
            algorithms=[settings.ALGORITHM],
            # PyJWT checks exp only when it is present: without "require" a
            # signed token lacking exp would never expire.
            options={"require": ["exp", "sub"]},
        )
    except jwt.PyJWTError:
        raise HTTPException(status_code=401, detail="Invalid or expired token")
    # Only the canonical form create_access_token writes: int() alone would
    # also take "+7", " 7", "07" and "0_7" as user 7.
    sub = payload["sub"]
    if not (isinstance(sub, str) and SUB_PATTERN.fullmatch(sub)):
        raise HTTPException(status_code=401, detail="Invalid or expired token")
    user_id = int(sub)
    if user_id > ID_MAX:
        raise HTTPException(status_code=401, detail="Invalid or expired token")

    user = await session.get(User, user_id)
    if user is None:
        raise HTTPException(status_code=401, detail="User not found")
    return user
