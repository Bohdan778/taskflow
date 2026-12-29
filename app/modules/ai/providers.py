"""AI providers the assistant can talk to (#33, ТЗ 11.1): one interface,
AIProvider, and an implementation per provider. Every call takes the key,
and a provider keeps none.

Anthropic answers with the user's own key (BYOK, ТЗ 11.2), so it is also a
UserKeyProvider: it checks that a key works, which costs the user nothing,
since listing models spends no tokens. Cloudflare (cloudflare.py, #422)
answers with this server's key and is not in PROVIDERS, the list users save
keys for. service.choose_model picks the one that answers.

A call asks once, with no retries, and holds no database connection. What a
provider says in an error may repeat the user's text, so it goes neither into
an exception nor into a log."""

import asyncio
import enum
import re
from collections.abc import Sequence
from typing import Any, Protocol

import anthropic
from anthropic.types import MessageParam, ToolParam

from app.modules.ai.chat import (
    AssistantMessage,
    ChatReply,
    Cost,
    Message,
    Stop,
    ToolCall,
    ToolSpec,
    Usage,
    UserMessage,
    cost_per_million,
    is_empty,
)


class AIProviderName(enum.StrEnum):
    ANTHROPIC = "anthropic"


class KeyRejected(Exception):
    """The provider does not accept the key: wrong, revoked, or without the
    permission the assistant needs."""


class ProviderUnavailable(Exception):
    """The provider did not answer: down, slow, busy, or answering something
    unexpected. The key may be fine, and asking again later may work."""


class LimitReached(Exception):
    """The provider answers no more for now: the free daily limit is used up,
    or the account has no money left. Asking again at once does not help."""


class AIProvider(Protocol):
    """A provider that can answer (#422)."""

    @property
    def name(self) -> str: ...

    @property
    def display_name(self) -> str: ...

    @property
    def model(self) -> str: ...

    async def chat(
        self,
        api_key: str,
        *,
        system: str,
        messages: Sequence[Message],
        tools: Sequence[ToolSpec],
    ) -> ChatReply:
        """Ask the model to continue the conversation. Raises KeyRejected,
        LimitReached or ProviderUnavailable."""
        ...

    def cost(self, usage: Usage) -> Cost:
        """What the tokens cost, at this provider's price (#37)."""
        ...


class UserKeyProvider(AIProvider, Protocol):
    """A provider users save a key of their own for (#33)."""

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

# Seconds for one answer of a model, bounded the same way. A question may take
# several (#36).
CHAT_TIMEOUT = 60.0
# The longest answer, the model's thinking included.
MAX_OUTPUT_TOKENS = 4096
# The user pays for it: the cheapest that calls tools well.
ANTHROPIC_MODEL = "claude-haiku-5-5"
# Its price in USD for a million tokens in and out, for prompts up to 100,000
# tokens (read 2026-12-29); longer ones cost 5 times as much, which the
# estimate leaves out.
ANTHROPIC_USD_PER_MILLION = ("0.10", "0.50")

_ANTHROPIC_KEY = re.compile(r"sk-ant-[A-Za-z0-9_-]{20,}")


def _anthropic_id(call_id: str) -> str:
    """The id of a call as Anthropic takes it: another provider's may hold
    other characters."""
    return re.sub(r"[^A-Za-z0-9_-]", "_", call_id)


class AnthropicProvider:
    name = AIProviderName.ANTHROPIC
    display_name = "Anthropic (Claude)"
    model = ANTHROPIC_MODEL

    def _client(self, api_key: str, timeout: float) -> anthropic.AsyncAnthropic:
        # The key is passed in, never read from the environment: an
        # ANTHROPIC_API_KEY of the server must not stand in for the user's.
        return anthropic.AsyncAnthropic(
            api_key=api_key,
            base_url=ANTHROPIC_BASE_URL,
            timeout=timeout,
            max_retries=0,
        )

    def looks_like_key(self, api_key: str) -> bool:
        return _ANTHROPIC_KEY.fullmatch(api_key) is not None

    def cost(self, usage: Usage) -> Cost:
        return cost_per_million(usage, "usd", *ANTHROPIC_USD_PER_MILLION)

    async def verify_key(self, api_key: str) -> None:
        try:
            async with (
                asyncio.timeout(VERIFY_TIMEOUT),
                self._client(api_key, VERIFY_TIMEOUT) as client,
            ):
                await client.models.list(limit=1)
        except TimeoutError as exc:
            raise ProviderUnavailable("TimeoutError") from exc
        except (anthropic.AuthenticationError, anthropic.PermissionDeniedError) as exc:
            raise KeyRejected from exc
        except anthropic.APIError as exc:
            # A connection error, a timeout, 429, 5xx or an answer that is
            # not what the API answers. The SDK's messages carry no key.
            raise ProviderUnavailable(type(exc).__name__) from exc

    async def chat(
        self,
        api_key: str,
        *,
        system: str,
        messages: Sequence[Message],
        tools: Sequence[ToolSpec],
    ) -> ChatReply:
        try:
            async with (
                asyncio.timeout(CHAT_TIMEOUT),
                self._client(api_key, CHAT_TIMEOUT) as client,
            ):
                answer = await client.messages.create(
                    model=self.model,
                    max_tokens=MAX_OUTPUT_TOKENS,
                    # Reading a few lists needs little thought, and thinking
                    # is paid for.
                    output_config={"effort": "low"},
                    system=system,
                    messages=[
                        self._message(message) for message in messages if not is_empty(message)
                    ],
                    tools=[self._tool(tool) for tool in tools],
                )
        except TimeoutError:
            raise ProviderUnavailable("TimeoutError") from None
        except (anthropic.AuthenticationError, anthropic.PermissionDeniedError) as exc:
            raise KeyRejected(type(exc).__name__) from None
        except anthropic.APIStatusError as exc:
            # An empty balance has also come as a 400 invalid_request_error.
            if exc.type == "billing_error" or "credit balance is too low" in exc.message:
                raise LimitReached("billing_error") from None
            raise ProviderUnavailable(f"HTTP {exc.status_code}") from None
        except anthropic.APIError as exc:
            raise ProviderUnavailable(type(exc).__name__) from None
        except ValueError:  # not JSON
            raise ProviderUnavailable("unexpected answer") from None
        try:
            return self._reply(answer)
        except (AttributeError, TypeError):
            # The SDK does not check that a 200 holds a message.
            raise ProviderUnavailable("unexpected answer") from None

    @staticmethod
    def _tool(tool: ToolSpec) -> ToolParam:
        return {
            "name": tool.name,
            "description": tool.description,
            "input_schema": tool.input_schema,
        }

    def _message(self, message: Message) -> MessageParam:
        if isinstance(message, UserMessage):
            return {"role": "user", "content": message.text}
        if isinstance(message, AssistantMessage):
            if message.provider == self.name and message.raw is not None:
                return {"role": "assistant", "content": message.raw}
            content: list[Any] = [{"type": "text", "text": message.text}] if message.text else []
            content += [
                {
                    "type": "tool_use",
                    "id": _anthropic_id(call.id),
                    "name": call.name,
                    # Only an object is accepted here, even after a tool
                    # refused what the model sent.
                    "input": call.arguments if isinstance(call.arguments, dict) else {},
                }
                for call in message.tool_calls
            ]
            return {"role": "assistant", "content": content}
        return {
            "role": "user",
            "content": [
                {
                    "type": "tool_result",
                    "tool_use_id": _anthropic_id(output.call_id),
                    "content": output.as_json(),
                    "is_error": output.is_error,
                }
                for output in message.outputs
            ],
        }

    def _reply(self, answer: anthropic.types.Message) -> ChatReply:
        stop = _ANTHROPIC_STOPS.get(answer.stop_reason or "")
        if stop is None:
            raise ProviderUnavailable("unexpected stop_reason")
        calls = tuple(
            ToolCall(block.id, block.name, block.input)
            for block in answer.content
            if block.type == "tool_use"
        )
        text = "".join(block.text for block in answer.content if block.type == "text")
        if (stop == "end" and not text) or (stop == "tools" and not calls):
            raise ProviderUnavailable("empty answer")
        # A turn cut short may hold a call that nobody answers, and Anthropic
        # refuses a conversation with one: only its text goes back.
        whole = stop in ("end", "tools")
        return ChatReply(
            AssistantMessage(
                text,
                calls if stop == "tools" else (),
                provider=self.name,
                raw=answer.content if whole else None,
            ),
            Usage(answer.usage.input_tokens, answer.usage.output_tokens),
            stop,
        )


# The rest is an answer that cannot be used (a schema that failed) or one
# that this server never asks for (server tools, stop sequences).
_ANTHROPIC_STOPS: dict[str, Stop] = {
    "end_turn": "end",
    "tool_use": "tools",
    "max_tokens": "length",
    "model_context_window_exceeded": "length",
    "refusal": "refused",
}


# The providers users save a key for; Settings shows them all.
PROVIDERS: dict[AIProviderName, UserKeyProvider] = {
    AIProviderName.ANTHROPIC: AnthropicProvider(),
}


def get_provider(name: AIProviderName) -> UserKeyProvider:
    return PROVIDERS[name]
