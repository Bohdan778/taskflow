"""Encryption of credentials stored in the database (#38): tokens of
connected services. The key is settings.CREDENTIALS_ENCRYPTION_KEY, kept
outside the database, so a copy of the database alone reveals none of them.

Fernet (AES-128-CBC with HMAC-SHA256) also authenticates the text and dates
it: a changed token does not decrypt, nor, with ttl, one that is too old.

The OAuth state handed to Google and back (#38) is encrypted with a key of
its own (#328), derived from CREDENTIALS_ENCRYPTION_KEY with HKDF: a state
never decrypts as a stored credential nor the other way round, and no new
setting is needed. encrypt_state and decrypt_state use it."""

import base64

from cryptography.fernet import Fernet, InvalidToken
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.kdf.hkdf import HKDF

from app.core.config import settings

_STATE_KEY_INFO = b"taskflow oauth state key v1"


class DecryptionError(Exception):
    """Not a text encrypt() wrote with the current key, or older than ttl."""


def _credentials_fernet() -> Fernet | None:
    key = settings.CREDENTIALS_ENCRYPTION_KEY
    return None if key is None else Fernet(key)


def _state_fernet() -> Fernet | None:
    key = settings.CREDENTIALS_ENCRYPTION_KEY
    if key is None:
        return None
    derived = HKDF(algorithm=hashes.SHA256(), length=32, salt=None, info=_STATE_KEY_INFO).derive(
        base64.urlsafe_b64decode(key)
    )
    return Fernet(base64.urlsafe_b64encode(derived))


def _encrypt(fernet: Fernet | None, text: str) -> str:
    if fernet is None:
        raise RuntimeError("CREDENTIALS_ENCRYPTION_KEY is not set")
    return fernet.encrypt(text.encode()).decode()


def _decrypt(fernet: Fernet | None, token: str, ttl: int | None) -> str:
    if fernet is None:
        raise DecryptionError("CREDENTIALS_ENCRYPTION_KEY is not set")
    try:
        # As bytes: Fernet raises ValueError for a str that is not ASCII.
        return fernet.decrypt(token.encode(), ttl).decode()
    except InvalidToken as exc:
        raise DecryptionError("not encrypted with the current key, or too old") from exc


def encrypt(text: str) -> str:
    return _encrypt(_credentials_fernet(), text)


def decrypt(token: str, ttl: int | None = None) -> str:
    """The text encrypt() got; with ttl, only within that many seconds."""
    return _decrypt(_credentials_fernet(), token, ttl)


def encrypt_state(text: str) -> str:
    """For the OAuth state only (#328): the key differs from encrypt()'s."""
    return _encrypt(_state_fernet(), text)


def decrypt_state(token: str, ttl: int | None = None) -> str:
    """The text encrypt_state() got; with ttl, only within that many seconds."""
    return _decrypt(_state_fernet(), token, ttl)
