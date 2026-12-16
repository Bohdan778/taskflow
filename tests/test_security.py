"""app/core/security.py: the password and token contract, without HTTP.

The API tests cover the same through the routes (test_auth.py,
test_data_isolation.py); these pin the functions other callers (a bot, AI
tools) will use directly."""

from datetime import UTC, datetime, timedelta

import jwt
import pytest

from app.core.config import settings
from app.core.database import ID_MAX
from app.core.security import (
    TokenClaims,
    create_access_token,
    decode_access_token,
    hash_password,
    verify_password,
)


def _token(claims: dict) -> str:
    return jwt.encode(claims, settings.SECRET_KEY, algorithm=settings.ALGORITHM)


FUTURE = datetime.now(UTC) + timedelta(hours=1)


async def test_password_hash_verifies_only_the_same_password():
    password_hash = await hash_password("password123")

    assert password_hash != "password123"
    assert await verify_password(password_hash, "password123")
    assert not await verify_password(password_hash, "password124")


def test_token_round_trip_gives_the_user_id_and_token_version():
    assert decode_access_token(create_access_token(42, 3)) == TokenClaims(user_id=42, version=3)


@pytest.mark.parametrize(
    "claims",
    [
        {"sub": "7", "ver": 0},  # no exp: would never expire
        {"exp": FUTURE, "ver": 0},  # no sub
        {"sub": "7", "exp": FUTURE},  # no ver: from before #237, or forged
        {"sub": "7", "ver": 0, "exp": datetime.now(UTC) - timedelta(seconds=1)},  # expired
        {"sub": "+7", "ver": 0, "exp": FUTURE},
        {"sub": "07", "ver": 0, "exp": FUTURE},
        {"sub": "0_7", "ver": 0, "exp": FUTURE},
        {"sub": " 7", "ver": 0, "exp": FUTURE},
        {"sub": 7, "ver": 0, "exp": FUTURE},  # not a string
        {"sub": str(ID_MAX + 1), "ver": 0, "exp": FUTURE},
        {"sub": "7", "ver": "0", "exp": FUTURE},  # ver not a number
        {"sub": "7", "ver": False, "exp": FUTURE},  # a bool is an int in Python
        {"sub": "7", "ver": 0.0, "exp": FUTURE},
        {"sub": "7", "ver": -1, "exp": FUTURE},
        {"sub": "7", "ver": ID_MAX + 1, "exp": FUTURE},  # past the INTEGER column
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
    ],
)
def test_invalid_tokens_decode_to_none(claims):
    assert decode_access_token(_token(claims)) is None


def test_token_signed_with_another_key_decodes_to_none():
    another_key = "another-key-of-at-least-32-bytes!"
    forged = jwt.encode(
        {"sub": "7", "ver": 0, "exp": FUTURE}, another_key, algorithm=settings.ALGORITHM
    )
    assert decode_access_token(forged) is None


def test_largest_id_and_version_are_accepted():
    claims = _token({"sub": str(ID_MAX), "ver": ID_MAX, "exp": FUTURE})
    assert decode_access_token(claims) == TokenClaims(user_id=ID_MAX, version=ID_MAX)
