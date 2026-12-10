"""Encryption of credentials stored in the database (#38): tokens of
connected services. The key is settings.CREDENTIALS_ENCRYPTION_KEY, kept
outside the database, so a copy of the database alone reveals none of them.

Fernet (AES-128-CBC with HMAC-SHA256) also authenticates the text and dates
it: a changed token does not decrypt, nor, with ttl, one that is too old."""

from cryptography.fernet import Fernet, InvalidToken

from app.core.config import settings


class DecryptionError(Exception):
    """Not a text encrypt() wrote with the current key, or older than ttl."""


def encrypt(text: str) -> str:
    if settings.CREDENTIALS_ENCRYPTION_KEY is None:
        raise RuntimeError("CREDENTIALS_ENCRYPTION_KEY is not set")
    return Fernet(settings.CREDENTIALS_ENCRYPTION_KEY).encrypt(text.encode()).decode()


def decrypt(token: str, ttl: int | None = None) -> str:
    """The text encrypt() got; with ttl, only within that many seconds."""
    if settings.CREDENTIALS_ENCRYPTION_KEY is None:
        raise DecryptionError("CREDENTIALS_ENCRYPTION_KEY is not set")
    try:
        # As bytes: Fernet raises ValueError for a str that is not ASCII.
        return Fernet(settings.CREDENTIALS_ENCRYPTION_KEY).decrypt(token.encode(), ttl).decode()
    except InvalidToken as exc:
        raise DecryptionError("not encrypted with the current key, or too old") from exc
