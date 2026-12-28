"""A local stand-in for Cloudflare Workers AI (#422), over real HTTP: the
OpenAI-compatible chat completions of one account."""

import asyncio
import json
from dataclasses import dataclass, field
from typing import Any

from aiohttp import web

ACCOUNT_ID = "0123456789abcdef0123456789abcdef"
TOKEN = "cloudflare-test-token-0123456789"


def text(content: str | None) -> dict[str, Any]:
    return {"message": {"role": "assistant", "content": content}, "finish_reason": "stop"}


def calls(*made: tuple[str, str, Any]) -> dict[str, Any]:
    """An answer that calls tools: (id, name, arguments); arguments that are
    text go as they are, others as JSON."""
    return {
        "message": {
            "role": "assistant",
            "content": None,
            "tool_calls": [
                {
                    "id": id_,
                    "type": "function",
                    "function": {
                        "name": name,
                        "arguments": args if isinstance(args, str) else json.dumps(args),
                    },
                }
                for id_, name, args in made
            ],
        },
        "finish_reason": "tool_calls",
    }


@dataclass
class FakeCloudflare:
    # Answers in order: a choice, or a whole response to send as it is.
    replies: list[dict[str, Any] | web.Response] = field(default_factory=list)
    # Answer every request with this status and body instead.
    broken: tuple[int, Any] | None = None
    # Seconds to wait before answering.
    delay: float = 0
    # The body and the Authorization of every request, in order.
    bodies: list[dict[str, Any]] = field(default_factory=list)
    seen: list[str | None] = field(default_factory=list)

    def app(self) -> web.Application:
        app = web.Application()
        app.router.add_post(f"/accounts/{ACCOUNT_ID}/ai/v1/chat/completions", self._chat)
        return app

    async def _chat(self, request: web.Request) -> web.Response:
        self.seen.append(request.headers.get("Authorization"))
        self.bodies.append(await request.json())
        if self.delay:
            await asyncio.sleep(self.delay)
        if self.broken is not None:
            status, body = self.broken
            return web.json_response(body, status=status)
        reply = self.replies.pop(0)
        if isinstance(reply, web.Response):
            return reply
        return web.json_response(
            {
                "id": "chatcmpl-test",
                "object": "chat.completion",
                "created": 1,
                "model": self.bodies[-1]["model"],
                "choices": [{"index": 0, "logprobs": None, **reply}],
                "usage": {"prompt_tokens": 200, "completion_tokens": 40, "total_tokens": 240},
            }
        )
