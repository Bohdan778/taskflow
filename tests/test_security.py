"""app/core/security.py: the password and token contract, without HTTP.

The API tests cover the same through the routes (test_auth.py,
test_data_isolation.py); these pin the functions other callers (a bot, AI
tools) will use directly."""

from datetime import UTC, datetime, timedelta

import jwt
import pytest
from argon2 import PasswordHasher

from app.core.config import settings
from app.core.database import ID_MAX
from app.core.security import (
    JTI_LENGTH,
    TokenClaims,
    create_access_token,
    decode_access_token,
    hash_password,
    needs_rehash,
    verify_password,
)


def _token(claims: dict) -> str:
    return jwt.encode(claims, settings.SECRET_KEY, algorithm=settings.ALGORITHM)


FUTURE = datetime.now(UTC) + timedelta(hours=1)
JTI = "A" * JTI_LENGTH


async def test_password_hash_verifies_only_the_same_password():
    password_hash = await hash_password("tram-violet-36")

    assert password_hash != "tram-violet-36"
    assert await verify_password(password_hash, "tram-violet-36")
    assert not await verify_password(password_hash, "password124")


def test_token_round_trip_gives_the_user_id_token_version_id_and_expiry():
    before = datetime.now(UTC).replace(microsecond=0)

    claims = decode_access_token(create_access_token(42, 3))

    assert isinstance(claims, TokenClaims)
    assert (claims.user_id, claims.version) == (42, 3)
    assert len(claims.jti) == JTI_LENGTH
    lifetime = timedelta(minutes=settings.ACCESS_TOKEN_EXPIRE_MINUTES)
    assert before + lifetime <= claims.expires_at <= datetime.now(UTC) + lifetime


def test_every_token_gets_an_id_of_its_own():
    """Logging out one device revokes one id (#328): two logins of the same
    user in the same second must not share it."""
    ids = {decode_access_token(create_access_token(42, 3)).jti for _ in range(50)}  # type: ignore[union-attr]

    assert len(ids) == 50


async def test_needs_rehash_tells_a_hash_made_with_other_parameters():
    """After a login the hash is made again with the current parameters (#328).
    The current hasher is conftest's cheap one: `other` differs from it."""
    other = PasswordHasher(time_cost=2, memory_cost=16, parallelism=1)

    assert needs_rehash(other.hash("tram-violet-36"))
    assert not needs_rehash(await hash_password("tram-violet-36"))


@pytest.mark.parametrize(
    "claims",
    [
        {"jti": JTI, "sub": "7", "ver": 0},  # no exp: would never expire
        {"jti": JTI, "exp": FUTURE, "ver": 0},  # no sub
        {"jti": JTI, "sub": "7", "exp": FUTURE},  # no ver: from before #237, or forged
        {
            "jti": JTI,
            "sub": "7",
            "ver": 0,
            "exp": datetime.now(UTC) - timedelta(seconds=1),
        },  # expired
        {"jti": JTI, "sub": "+7", "ver": 0, "exp": FUTURE},
        {"jti": JTI, "sub": "07", "ver": 0, "exp": FUTURE},
        {"jti": JTI, "sub": "0_7", "ver": 0, "exp": FUTURE},
        {"jti": JTI, "sub": " 7", "ver": 0, "exp": FUTURE},
        {"jti": JTI, "sub": 7, "ver": 0, "exp": FUTURE},  # not a string
        {"jti": JTI, "sub": str(ID_MAX + 1), "ver": 0, "exp": FUTURE},
        {"jti": JTI, "sub": "7", "ver": "0", "exp": FUTURE},  # ver not a number
        {"jti": JTI, "sub": "7", "ver": False, "exp": FUTURE},  # a bool is an int in Python
        {"jti": JTI, "sub": "7", "ver": 0.0, "exp": FUTURE},
        {"jti": JTI, "sub": "7", "ver": -1, "exp": FUTURE},
        {"jti": JTI, "sub": "7", "ver": ID_MAX + 1, "exp": FUTURE},  # past the INTEGER column
        {"sub": "7", "ver": 0, "exp": FUTURE},  # no jti: from before #328
        {"jti": "A" * (JTI_LENGTH - 1), "sub": "7", "ver": 0, "exp": FUTURE},
        {"jti": "A" * JTI_LENGTH + "A", "sub": "7", "ver": 0, "exp": FUTURE},
        {"jti": "A" * (JTI_LENGTH - 1) + "=", "sub": "7", "ver": 0, "exp": FUTURE},
        {"jti": 7, "sub": "7", "ver": 0, "exp": FUTURE},
        {"jti": JTI, "sub": "7", "ver": 0, "exp": 10**20},  # past what a datetime holds
    ],
    ids=[
        "no exp",
        "no sub",
        "no ver",
        "expired",
        "signed",
        "zero-padded",
        "underscored",
        "padded",
        "int sub",
        "above ID_MAX",
        "string ver",
        "bool ver",
        "float ver",
        "negative ver",
        "ver above INTEGER",
        "no jti",
        "short jti",
        "long jti",
        "jti outside base64url",
        "int jti",
        "exp past year 9999",
    ],
)
def test_invalid_tokens_decode_to_none(claims):
    assert decode_access_token(_token(claims)) is None


def test_token_signed_with_another_key_decodes_to_none():
    another_key = "another-key-of-at-least-32-bytes!"
    forged = jwt.encode(
        {"jti": JTI, "sub": "7", "ver": 0, "exp": FUTURE}, another_key, algorithm=settings.ALGORITHM
    )
    assert decode_access_token(forged) is None


def test_largest_id_and_version_are_accepted():
    exp = FUTURE.replace(microsecond=0)
    claims = _token({"jti": JTI, "sub": str(ID_MAX), "ver": ID_MAX, "exp": exp})
    assert decode_access_token(claims) == TokenClaims(
        user_id=ID_MAX, version=ID_MAX, jti=JTI, expires_at=exp
    )
