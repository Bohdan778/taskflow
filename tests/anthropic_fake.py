"""A local stand-in for Anthropic's API (#33), over real HTTP: GET
/v1/models answers as Anthropic does for a key it knows, with 401 for one it
does not, and with what `broken` says when it is down. POST /v1/messages
(#422) answers with the next of `replies`."""

import asyncio
from dataclasses import dataclass, field
from typing import Any

from aiohttp import web

# Of the form of Anthropic's keys, and known to the fake.
GOOD_KEY = "sk-ant-api03-" + "A" * 80 + "-goodKEY1"
OTHER_GOOD_KEY = "sk-ant-api03-" + "B" * 80 + "-goodKEY2"
# Of the form, but the fake does not know it.
UNKNOWN_KEY = "sk-ant-api03-" + "C" * 80 + "-unknown3"


@dataclass
class FakeAnthropic:
    keys: set[str] = field(default_factory=lambda: {GOOD_KEY, OTHER_GOOD_KEY})
    # Keys the fake knows but that may not list models (403).
    forbidden: set[str] = field(default_factory=set)
    # Answer every request with this status instead, and a Retry-After of
    # this many seconds, as Anthropic does with 429 and 529.
    broken: int | None = None
    # The type and text of that error, as Anthropic names them.
    error: tuple[str, str] = ("api_error", "Internal server error")
    retry_after: int = 30
    # Seconds to wait before answering.
    delay: float = 0
    # The key of every request, in order.
    seen: list[str | None] = field(default_factory=list)
    # Answers to POST /v1/messages, in order: (content blocks, stop_reason),
    # or a whole response to send as it is.
    replies: list[tuple[list[dict[str, Any]], str] | web.Response] = field(default_factory=list)
    # The body of every POST /v1/messages, in order.
    bodies: list[dict[str, Any]] = field(default_factory=list)

    def app(self) -> web.Application:
        app = web.Application()
        app.router.add_get("/v1/models", self._models)
        app.router.add_post("/v1/messages", self._messages)
        return app

    @staticmethod
    def _error(status: int, kind: str, message: str) -> web.Response:
        return web.json_response(
            {"type": "error", "error": {"type": kind, "message": message}}, status=status
        )

    async def _refusal(self, request: web.Request) -> web.Response | None:
        """The error to answer the request with, if any."""
        # The SDK sends a key as a bearer token; x-api-key is the older way.
        bearer = request.headers.get("Authorization", "")
        key = bearer.removeprefix("Bearer ") if bearer.startswith("Bearer ") else None
        key = key or request.headers.get("x-api-key")
        self.seen.append(key)
        if self.delay:
            await asyncio.sleep(self.delay)
        if self.broken is not None:
            error = self._error(self.broken, *self.error)
            error.headers["retry-after"] = str(self.retry_after)
            return error
        if key not in self.keys:
            return self._error(401, "authentication_error", "invalid x-api-key")
        if key in self.forbidden:
            return self._error(403, "permission_error", "not allowed")
        return None

    async def _messages(self, request: web.Request) -> web.Response:
        self.bodies.append(await request.json())
        if error := await self._refusal(request):
            return error
        reply = self.replies.pop(0)
        if isinstance(reply, web.Response):
            return reply
        content, stop_reason = reply
        return web.json_response(
            {
                "id": "msg_test",
                "type": "message",
                "role": "assistant",
                "model": self.bodies[-1]["model"],
                "content": content,
                "stop_reason": stop_reason,
                "stop_sequence": None,
                "usage": {"input_tokens": 120, "output_tokens": 30},
            }
        )

    async def _models(self, request: web.Request) -> web.Response:
        if error := await self._refusal(request):
            return error
        return web.json_response(
            {
                "data": [
                    {
                        "type": "model",
                        "id": "claude-test-1",
                        "display_name": "Claude Test",
                        "created_at": "2026-01-01T00:00:00Z",
                    }
                ],
                "has_more": False,
                "first_id": "claude-test-1",
                "last_id": "claude-test-1",
            }
        )
