"""Password hashing and access tokens: everything that knows their format."""

import asyncio
import os
import re
import secrets
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta

import jwt
from argon2 import PasswordHasher
from argon2.exceptions import VerifyMismatchError

from app.core.config import settings
from app.core.database import ID_MAX

ph = PasswordHasher()
# At most as many digits as ID_MAX, so int() never meets a huge string.
_SUB_PATTERN = re.compile(rf"[1-9][0-9]{{0,{len(str(ID_MAX)) - 1}}}")


# Argon2 takes tens of milliseconds of CPU and 64 MiB of memory per hash, on
# purpose. Both functions run it in worker threads of their own (argon2-cffi
# releases the GIL), so a login or a registration does not stop the event loop
# and other requests are served meanwhile (#252). They are async so that no
# caller can run the hash on the loop. One hash already keeps `parallelism`
# cores busy (libargon2 computes its lanes in threads), so at most
# cores / parallelism hashes run at once: more would not finish a burst of
# logins sooner, only take more memory and starve the event loop of CPU. The
# rest wait their turn in the pool's queue.
#
# Cores are those this process may run on (its affinity mask, so a container
# pinned to 2 cores of a big host counts 2), where the platform has such a mask
# (Linux); elsewhere all of them. A CPU quota (`docker --cpus`) is not visible
# here: PASSWORD_HASH_WORKERS then sets the size (#231). The limit holds per
# process: `uvicorn --workers N` runs N pools.
def _hash_workers(parallelism: int) -> int:
    affinity = getattr(os, "sched_getaffinity", None)
    cores = len(affinity(0)) if affinity else (os.cpu_count() or 1)
    return max(1, cores // parallelism)


def _pool_size(configured: int | None, parallelism: int) -> int:
    """PASSWORD_HASH_WORKERS when set (a CPU quota is not visible above),
    otherwise the count from the cores."""
    return configured or _hash_workers(parallelism)


HASH_WORKERS = _pool_size(settings.PASSWORD_HASH_WORKERS, ph.parallelism)
_hash_pool = ThreadPoolExecutor(max_workers=HASH_WORKERS, thread_name_prefix="argon2")


async def hash_password(password: str) -> str:
    return await asyncio.get_running_loop().run_in_executor(_hash_pool, ph.hash, password)


def _verify_sync(password_hash: str, password: str) -> bool:
    try:
        return ph.verify(password_hash, password)
    except VerifyMismatchError:
        return False


async def verify_password(password_hash: str, password: str) -> bool:
    return await asyncio.get_running_loop().run_in_executor(
        _hash_pool, _verify_sync, password_hash, password
    )


def needs_rehash(password_hash: str) -> bool:
    """Whether the hash was made with other parameters than the current
    hasher's (#328): after a login with the right password it is hashed
    again, so a change of the parameters reaches old accounts too. Reads the
    hash's header only, no Argon2 runs."""
    return ph.check_needs_rehash(password_hash)


# A hash of a random password nobody knows, made by the current hasher, so it
# has the parameters a user's hash has and verifying it costs the same time.
_nobody_hash: tuple[PasswordHasher, str] | None = None


async def make_hash_of_nobody() -> str:
    """The hash verify_password_of_nobody checks against, made when there is
    none yet or the hasher has changed. The API makes it at startup, so the
    first unknown email does not wait for a hash on top of the verify."""
    global _nobody_hash
    if _nobody_hash is None or _nobody_hash[0] is not ph:
        _nobody_hash = (ph, await hash_password(secrets.token_urlsafe(32)))
    return _nobody_hash[1]


async def verify_password_of_nobody(password: str) -> None:
    """Spend the time verify_password spends, for a login whose email has no
    user: otherwise an unknown email would answer at once and a wrong password
    only after Argon2, and the time would tell which emails are registered
    (#254)."""
    await verify_password(await make_hash_of_nobody(), password)


@dataclass(frozen=True)
class TokenClaims:
    user_id: int
    # The user's token version when the token was made (#237): a password
    # change or a logout everywhere raises users.token_version, and a token
    # with another version no longer authenticates.
    version: int
    # The token's own id (#328): logging out on one device revokes this id
    # only, until the token would have expired anyway.
    jti: str
    expires_at: datetime


# A token id: 16 random bytes in base64url. Only that shape is accepted back.
JTI_LENGTH = 22
_JTI_PATTERN = re.compile(rf"[A-Za-z0-9_-]{{{JTI_LENGTH}}}")


def create_access_token(user_id: int, token_version: int) -> str:
    expire = datetime.now(UTC) + timedelta(minutes=settings.ACCESS_TOKEN_EXPIRE_MINUTES)
    payload = {
        "sub": str(user_id),
        "ver": token_version,
        "jti": secrets.token_urlsafe(16),
        "exp": expire,
    }
    return jwt.encode(payload, settings.SECRET_KEY, algorithm=settings.ALGORITHM)


def decode_access_token(token: str) -> TokenClaims | None:
    """The claims of a valid token create_access_token wrote, or None for an
    invalid, expired or malformed one. The caller compares the version with
    the user's."""
    try:
        payload = jwt.decode(
            token,
            settings.SECRET_KEY,
            algorithms=[settings.ALGORITHM],
            # PyJWT checks exp only when it is present: without "require" a
            # signed token lacking exp would never expire. A token without
            # ver (one made before #237) would escape every logout, and one
            # without jti (made before #328) the logout of its device.
            options={"require": ["exp", "sub", "ver", "jti"]},
        )
    except jwt.PyJWTError:
        return None
    # Only the canonical form create_access_token writes: int() alone would
    # also take "+7", " 7", "07" and "0_7" as user 7.
    sub = payload["sub"]
    if not (isinstance(sub, str) and _SUB_PATTERN.fullmatch(sub)):
        return None
    user_id = int(sub)
    # A JSON integer the INTEGER column can hold; bool is an int in Python.
    version = payload["ver"]
    if type(version) is not int or not 0 <= version <= ID_MAX:
        return None
    jti = payload["jti"]
    if not (isinstance(jti, str) and _JTI_PATTERN.fullmatch(jti)):
        return None
    # PyJWT has checked that exp is a number in the future; one past what a
    # datetime holds is refused, not a 500.
    try:
        expires_at = datetime.fromtimestamp(payload["exp"], UTC)
    except (OverflowError, ValueError, OSError):
        return None
    if user_id > ID_MAX:
        return None
    return TokenClaims(user_id, version, jti, expires_at)
