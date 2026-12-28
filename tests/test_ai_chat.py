"""Asking a model (#422): the settings of the server's own provider, the
calls to Anthropic and Cloudflare, and whose key answers."""

import pytest
from pydantic import ValidationError

from app.core.config import Settings, settings

ACCOUNT_ID = "0123456789abcdef0123456789abcdef"
TOKEN = "cloudflare-test-token-0123456789"


# --- settings ---------------------------------------------------------------------


def _settings(**values) -> Settings:
    """Settings from these values alone, not from .env."""
    return Settings(
        _env_file=None, DATABASE_URL=settings.DATABASE_URL, SECRET_KEY="x" * 32, **values
    )


@pytest.mark.parametrize("values", [{}, {"CLOUDFLARE_ACCOUNT_ID": "", "CLOUDFLARE_AI_TOKEN": " "}])
def test_cloudflare_is_optional(values):
    built = _settings(**values)
    assert built.CLOUDFLARE_ACCOUNT_ID is None
    assert built.CLOUDFLARE_AI_TOKEN is None
    assert built.CLOUDFLARE_AI_MODEL == "@cf/google/gemma-4-26b-a4b-it"


def test_an_empty_model_is_the_default_one():
    assert _settings(CLOUDFLARE_AI_MODEL="").CLOUDFLARE_AI_MODEL == "@cf/google/gemma-4-26b-a4b-it"


@pytest.mark.parametrize(
    ("given", "missing"),
    [
        ({"CLOUDFLARE_AI_TOKEN": TOKEN}, "CLOUDFLARE_ACCOUNT_ID is missing"),
        ({"CLOUDFLARE_ACCOUNT_ID": ACCOUNT_ID}, "CLOUDFLARE_AI_TOKEN is missing"),
    ],
)
def test_cloudflare_needs_both_values(given, missing):
    with pytest.raises(ValidationError) as caught:
        _settings(**given)
    assert missing in str(caught.value)
    assert TOKEN not in str(caught.value)


def test_cloudflare_account_id_is_32_hex_characters():
    # It goes into the address of every request.
    with pytest.raises(ValidationError, match="CLOUDFLARE_ACCOUNT_ID"):
        _settings(CLOUDFLARE_ACCOUNT_ID="abc/../x", CLOUDFLARE_AI_TOKEN=TOKEN)
