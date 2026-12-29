"""Cloudflare Workers AI (#422): the assistant's model for users without an
AI key of their own. It answers with this server's account and token
(CLOUDFLARE_*), whose free daily limit is one for the whole site.

The API is the OpenAI-compatible one; Cloudflare's own differs from model to
model. The address holds the account's id, so no exception from the HTTP
client leaves this file, nor does what an error answer says."""

import json
import logging
from collections.abc import Sequence
from typing import Any

import aiohttp

from app.core.config import CLOUDFLARE_AI_MODEL_DEFAULT, settings
from app.modules.ai import providers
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
from app.modules.ai.providers import KeyRejected, LimitReached, ProviderUnavailable

logger = logging.getLogger(__name__)

# Tests point it at a local stand-in (tests/cloudflare_fake.py).
CLOUDFLARE_BASE_URL = "https://api.cloudflare.com/client/v4"

# The daily free limit is used up, until 00:00 UTC: 3036 in Cloudflare's list
# of errors, 4006 in answers people have seen. Any other 429 is a busy model
# (3040) or too many requests in a minute, which pass by themselves.
_LIMIT_CODES = {"3036", "4006"}

# Neurons for a million tokens in and out, of CLOUDFLARE_AI_MODEL_DEFAULT
# (read 2026-12-28). Another model is counted at this price too.
NEURONS_PER_MILLION = ("9091", "27273")


def configured() -> bool:
    return bool(settings.CLOUDFLARE_ACCOUNT_ID and settings.CLOUDFLARE_AI_TOKEN)


def warn_if_priced_as_default() -> None:
    """At start (#37): another model than the default is counted at the
    default's price (NEURONS_PER_MILLION), so the site's daily budget may
    let more through than Cloudflare's free limit."""
    model = settings.CLOUDFLARE_AI_MODEL
    if model != CLOUDFLARE_AI_MODEL_DEFAULT:
        logger.warning(
            "CLOUDFLARE_AI_MODEL is %s: its Neurons are counted at the price of %s. "
            "If it costs more, lower AI_FREE_NEURONS_PER_DAY",
            model,
            CLOUDFLARE_AI_MODEL_DEFAULT,
        )


class CloudflareProvider:
    name = "cloudflare"
    display_name = "Cloudflare Workers AI"

    @property
    def model(self) -> str:
        return settings.CLOUDFLARE_AI_MODEL

    def cost(self, usage: Usage) -> Cost:
        return cost_per_million(usage, "neurons", *NEURONS_PER_MILLION)

    async def chat(
        self,
        api_key: str,
        *,
        system: str,
        messages: Sequence[Message],
        tools: Sequence[ToolSpec],
    ) -> ChatReply:
        account = settings.CLOUDFLARE_ACCOUNT_ID
        url = f"{CLOUDFLARE_BASE_URL}/accounts/{account}/ai/v1/chat/completions"
        body: dict[str, Any] = {
            "model": self.model,
            "max_completion_tokens": providers.MAX_OUTPUT_TOKENS,
            "messages": [{"role": "system", "content": system}]
            + [part for message in messages if not is_empty(message) for part in _message(message)],
        }
        if tools:
            body["tools"] = [_tool(tool) for tool in tools]
        timeout = aiohttp.ClientTimeout(total=providers.CHAT_TIMEOUT)
        try:
            async with (
                aiohttp.ClientSession(timeout=timeout) as http,
                http.post(
                    url,
                    json=body,
                    headers={"Authorization": f"Bearer {api_key}"},
                    allow_redirects=False,
                ) as response,
            ):
                status = response.status
                raw = await response.read()
        except (aiohttp.ClientError, TimeoutError) as exc:
            raise ProviderUnavailable(type(exc).__name__) from None
        try:
            answer = json.loads(raw)
        except ValueError:
            answer = None
        if status != 200:
            raise _error(status, answer)
        try:
            return _reply(answer)
        except (KeyError, IndexError, TypeError):
            raise ProviderUnavailable("unexpected answer") from None


def _tool(tool: ToolSpec) -> dict[str, Any]:
    return {
        "type": "function",
        "function": {
            "name": tool.name,
            "description": tool.description,
            "parameters": tool.input_schema,
        },
    }


def _message(message: Message) -> list[dict[str, Any]]:
    if isinstance(message, UserMessage):
        return [{"role": "user", "content": message.text}]
    if isinstance(message, AssistantMessage):
        turn: dict[str, Any] = {"role": "assistant", "content": message.text or None}
        if message.tool_calls:
            turn["tool_calls"] = [
                {
                    "id": call.id,
                    "type": "function",
                    "function": {"name": call.name, "arguments": _arguments(call.arguments)},
                }
                for call in message.tool_calls
            ]
        return [turn]
    return [
        {"role": "tool", "tool_call_id": output.call_id, "content": output.as_json()}
        for output in message.outputs
    ]


def _arguments(arguments: Any) -> str:
    # What was not an object is not repeated: the result of the tool says what
    # was wrong, and a conversation with broken JSON may be refused.
    return json.dumps(arguments if isinstance(arguments, dict) else {}, ensure_ascii=False)


def _error(status: int, answer: Any) -> Exception:
    """The exception for an error answer. Its text is the status and
    Cloudflare's codes, which are numbers, and never the message."""
    codes = _codes(answer)
    said = " ".join([f"HTTP {status}", *codes])
    if status in (401, 403):
        return KeyRejected(said)
    if status == 429 and _LIMIT_CODES.intersection(codes):
        return LimitReached(said)
    return ProviderUnavailable(said)


def _codes(answer: Any) -> list[str]:
    # Cloudflare's own form is {"errors": [...]}, OpenAI's {"error": {...}};
    # which one comes here is not documented.
    if not isinstance(answer, dict):
        return []
    errors = answer.get("errors")
    found = [*(errors if isinstance(errors, list) else []), answer.get("error")]
    codes = [str(error.get("code")) for error in found if isinstance(error, dict)]
    return [code for code in codes if code.isascii() and code.isdigit()]


def _reply(answer: Any) -> ChatReply:
    """Raises KeyError, IndexError or TypeError if the answer is not one."""
    choice = answer["choices"][0]
    message = choice["message"]
    text = message.get("content") if isinstance(message, dict) else None
    if not isinstance(message, dict) or not isinstance(text, str | None):
        raise TypeError
    stop: Stop
    calls: tuple[ToolCall, ...] = ()
    if choice.get("finish_reason") == "length":
        stop = "length"
    elif choice.get("finish_reason") == "content_filter":
        stop = "refused"
    elif message.get("tool_calls"):
        # Whatever finish_reason says: some models end such a turn with "stop".
        stop = "tools"
        calls = tuple(_call(call) for call in message["tool_calls"])
    elif text:
        stop = "end"
    else:
        raise TypeError
    return ChatReply(
        AssistantMessage(text or "", calls, provider=CloudflareProvider.name),
        _usage(answer.get("usage")),
        stop,
    )


def _call(call: Any) -> ToolCall:
    id_, name = call["id"], call["function"]["name"]
    arguments = call["function"].get("arguments") or {}  # a tool may need none
    if not isinstance(id_, str) or not isinstance(name, str):
        raise TypeError
    if isinstance(arguments, str):
        try:
            arguments = json.loads(arguments)
        except ValueError:
            pass  # run_tool refuses the text, and the model sees why
    return ToolCall(id_, name, arguments)


def _usage(usage: Any) -> Usage:
    # An answer is worth showing even if its tokens were not counted.
    def count(name: str) -> int:
        value = usage.get(name) if isinstance(usage, dict) else None
        return value if isinstance(value, int) else 0

    return Usage(count("prompt_tokens"), count("completion_tokens"))
