"""Encryption of stored credentials (#38): app/core/encryption.py."""

import time

import pytest
from cryptography.fernet import Fernet

from app.core import encryption
from app.core.config import settings


@pytest.fixture(autouse=True)
def key(monkeypatch):
    monkeypatch.setattr(settings, "CREDENTIALS_ENCRYPTION_KEY", Fernet.generate_key().decode())


def test_round_trip_hides_the_text():
    token = encryption.encrypt("1//refresh-токен")

    assert "refresh" not in token
    assert encryption.decrypt(token) == "1//refresh-токен"


def test_another_key_cannot_decrypt(monkeypatch):
    token = encryption.encrypt("secret")
    monkeypatch.setattr(settings, "CREDENTIALS_ENCRYPTION_KEY", Fernet.generate_key().decode())

    with pytest.raises(encryption.DecryptionError):
        encryption.decrypt(token)


@pytest.mark.parametrize("token", ["", "not-a-token", "gAAAAA==", "токен"])
def test_garbage_is_a_decryption_error(token):
    with pytest.raises(encryption.DecryptionError):
        encryption.decrypt(token)


def test_ttl_refuses_an_older_token(monkeypatch):
    token = encryption.encrypt("secret")
    issued = time.time()

    monkeypatch.setattr(time, "time", lambda: issued + 590)
    assert encryption.decrypt(token, ttl=600) == "secret"
    monkeypatch.setattr(time, "time", lambda: issued + 602)
    with pytest.raises(encryption.DecryptionError):
        encryption.decrypt(token, ttl=600)
    assert encryption.decrypt(token) == "secret"  # without ttl age does not matter


def test_without_a_key_nothing_is_encrypted_or_decrypted(monkeypatch):
    token = encryption.encrypt("secret")
    monkeypatch.setattr(settings, "CREDENTIALS_ENCRYPTION_KEY", None)

    with pytest.raises(encryption.DecryptionError):
        encryption.decrypt(token)
    with pytest.raises(RuntimeError, match="CREDENTIALS_ENCRYPTION_KEY"):
        encryption.encrypt("secret")
