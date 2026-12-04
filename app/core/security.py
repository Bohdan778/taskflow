import re
from datetime import UTC, datetime, timedelta

import jwt
from argon2 import PasswordHasher

from app.core.config import settings
from app.schemas.common import ID_MAX

ph = PasswordHasher()
# At most as many digits as ID_MAX, so int() never meets a huge string.
SUB_PATTERN = re.compile(rf"[1-9][0-9]{{0,{len(str(ID_MAX)) - 1}}}")


def create_access_token(user_id: int) -> str:
    expire = datetime.now(UTC) + timedelta(minutes=settings.ACCESS_TOKEN_EXPIRE_MINUTES)
    payload = {"sub": str(user_id), "exp": expire}
    return jwt.encode(payload, settings.SECRET_KEY, algorithm=settings.ALGORITHM)
