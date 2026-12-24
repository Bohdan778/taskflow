"""AI providers the assistant can talk to (#33, ТЗ 11.1): one interface,
AIProvider, and an implementation per provider. Keys are the users' own
(BYOK, ТЗ 11.2): every call takes the user's key, and a provider keeps none.

Anthropic is the first. The chat call (#36) and the usage log (#37) build on
this interface; for now a provider checks that a key works, which costs the
user nothing: listing models spends no tokens."""

import asyncio
import enum
import re
from typing import Protocol

import anthropic


class AIProviderName(enum.StrEnum):
    ANTHROPIC = "anthropic"


class KeyRejected(Exception):
    """The provider does not accept the key: wrong, revoked, or without the
    permission the assistant needs."""


class ProviderUnavailable(Exception):
    """The provider did not answer whether the key works: down, slow,
    rate limited or answering something unexpected. The key may be fine."""


class AIProvider(Protocol):
    name: AIProviderName
    display_name: str

    def looks_like_key(self, api_key: str) -> bool:
        """Whether the text has the form of this provider's keys, so that an
        obvious typo is refused without asking the provider."""
        ...

    async def verify_key(self, api_key: str) -> None:
        """Ask the provider whether the key works. Raises KeyRejected or
        ProviderUnavailable."""
        ...


# Tests point it at a local stand-in (tests/anthropic_fake.py).
ANTHROPIC_BASE_URL = "https://api.anthropic.com"
# Seconds for the whole check: a user waits on it in Settings. Bounded with
# asyncio.timeout and no retries: the SDK would wait out a 429's or 529's
# Retry-After, with no cap, before asking again.
VERIFY_TIMEOUT = 15.0

_ANTHROPIC_KEY = re.compile(r"sk-ant-[A-Za-z0-9_-]{20,}")


class AnthropicProvider:
    name = AIProviderName.ANTHROPIC
    display_name = "Anthropic (Claude)"

    def _client(self, api_key: str) -> anthropic.AsyncAnthropic:
        # The key is passed in, never read from the environment: an
        # ANTHROPIC_API_KEY of the server must not stand in for the user's.
        return anthropic.AsyncAnthropic(
            api_key=api_key,
            base_url=ANTHROPIC_BASE_URL,
            timeout=VERIFY_TIMEOUT,
            max_retries=0,
        )

    def looks_like_key(self, api_key: str) -> bool:
        return _ANTHROPIC_KEY.fullmatch(api_key) is not None

    async def verify_key(self, api_key: str) -> None:
        try:
            async with asyncio.timeout(VERIFY_TIMEOUT), self._client(api_key) as client:
                await client.models.list(limit=1)
        except TimeoutError as exc:
            raise ProviderUnavailable("TimeoutError") from exc
        except (anthropic.AuthenticationError, anthropic.PermissionDeniedError) as exc:
            raise KeyRejected from exc
        except anthropic.APIError as exc:
            # A connection error, a timeout, 429, 5xx or an answer that is
            # not what the API answers. The SDK's messages carry no key.
            raise ProviderUnavailable(type(exc).__name__) from exc


PROVIDERS: dict[AIProviderName, AIProvider] = {
    AIProviderName.ANTHROPIC: AnthropicProvider(),
}


def get_provider(name: AIProviderName) -> AIProvider:
    return PROVIDERS[name]
