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


# --- the OAuth state's own key (#328) ---------------------------------------


def test_state_round_trip():
    assert encryption.decrypt_state(encryption.encrypt_state('{"user_id": 1}')) == '{"user_id": 1}'


def test_a_state_does_not_decrypt_as_a_credential():
    """The state goes to Google and back through the browser; with a key of
    its own it can never pass for a stored credential."""
    with pytest.raises(encryption.DecryptionError):
        encryption.decrypt(encryption.encrypt_state("state"))


def test_a_credential_does_not_decrypt_as_a_state():
    with pytest.raises(encryption.DecryptionError):
        encryption.decrypt_state(encryption.encrypt("1//refresh"))


def test_the_state_key_follows_the_credentials_key(monkeypatch):
    """Derived from CREDENTIALS_ENCRYPTION_KEY: another key, another state key."""
    state = encryption.encrypt_state("state")
    monkeypatch.setattr(settings, "CREDENTIALS_ENCRYPTION_KEY", Fernet.generate_key().decode())

    with pytest.raises(encryption.DecryptionError):
        encryption.decrypt_state(state)


def test_state_ttl_refuses_an_older_state(monkeypatch):
    state = encryption.encrypt_state("state")
    issued = time.time()
    monkeypatch.setattr(time, "time", lambda: issued + 601)

    with pytest.raises(encryption.DecryptionError):
        encryption.decrypt_state(state, ttl=600)


def test_without_a_key_states_cannot_be_made_or_read(monkeypatch):
    monkeypatch.setattr(settings, "CREDENTIALS_ENCRYPTION_KEY", None)

    with pytest.raises(RuntimeError):
        encryption.encrypt_state("state")
    with pytest.raises(encryption.DecryptionError):
        encryption.decrypt_state("gAAAAA==")
