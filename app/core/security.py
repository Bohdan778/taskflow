"""Password hashing and access tokens: everything that knows their format."""

import re
from datetime import UTC, datetime, timedelta

import anyio.to_thread
import jwt
from argon2 import PasswordHasher
from argon2.exceptions import VerifyMismatchError

from app.core.config import settings
from app.core.database import ID_MAX

ph = PasswordHasher()
# At most as many digits as ID_MAX, so int() never meets a huge string.
_SUB_PATTERN = re.compile(rf"[1-9][0-9]{{0,{len(str(ID_MAX)) - 1}}}")


# Argon2 takes tens of milliseconds of CPU on purpose. Both functions run it in
# a worker thread (argon2-cffi releases the GIL), so a login or a registration
# does not stop the event loop and the other requests are served meanwhile
# (#252). They are async so that no caller can run the hash on the loop.


async def hash_password(password: str) -> str:
    return await anyio.to_thread.run_sync(ph.hash, password)


def _verify_sync(password_hash: str, password: str) -> bool:
    try:
        return ph.verify(password_hash, password)
    except VerifyMismatchError:
        return False


async def verify_password(password_hash: str, password: str) -> bool:
    return await anyio.to_thread.run_sync(_verify_sync, password_hash, password)


def create_access_token(user_id: int) -> str:
    expire = datetime.now(UTC) + timedelta(minutes=settings.ACCESS_TOKEN_EXPIRE_MINUTES)
    payload = {"sub": str(user_id), "exp": expire}
    return jwt.encode(payload, settings.SECRET_KEY, algorithm=settings.ALGORITHM)


def decode_access_token(token: str) -> int | None:
    """The user id of a valid token create_access_token wrote, or None for an
    invalid, expired or malformed one."""
    try:
        payload = jwt.decode(
            token,
            settings.SECRET_KEY,
            algorithms=[settings.ALGORITHM],
            # PyJWT checks exp only when it is present: without "require" a
            # signed token lacking exp would never expire.
            options={"require": ["exp", "sub"]},
        )
    except jwt.PyJWTError:
        return None
    # Only the canonical form create_access_token writes: int() alone would
    # also take "+7", " 7", "07" and "0_7" as user 7.
    sub = payload["sub"]
    if not (isinstance(sub, str) and _SUB_PATTERN.fullmatch(sub)):
        return None
    user_id = int(sub)
    return user_id if user_id <= ID_MAX else None
