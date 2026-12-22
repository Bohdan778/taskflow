"""A local stand-in for the Pwned Passwords range API (#207), over real HTTP.

GET /range/<first 5 hex of the SHA-1> answers one line "SUFFIX:COUNT" per
leaked hash with that prefix, as api.pwnedpasswords.com does, plus padding
lines with a count of 0 when asked for with "Add-Padding: true"."""

import asyncio
import hashlib
from dataclasses import dataclass, field

from aiohttp import web


def sha1(password: str) -> str:
    return hashlib.sha1(password.encode(), usedforsecurity=False).hexdigest().upper()


@dataclass
class FakePwned:
    leaked: dict[str, int] = field(default_factory=dict)  # password -> times seen
    # Answer every request with this status instead.
    broken: int | None = None
    # Answer every request with these bytes instead (a broken body).
    raw: bytes | None = None
    # Wait this long before answering, in seconds.
    delay: float = 0
    # Every prefix asked for, and whether padding was asked for.
    asked: list[tuple[str, bool]] = field(default_factory=list)

    def leak(self, password: str, count: int = 1000) -> None:
        self.leaked[password] = count

    def app(self) -> web.Application:
        app = web.Application()
        app.router.add_get("/range/{prefix}", self._range)
        return app

    async def _range(self, request: web.Request) -> web.Response:
        prefix = request.match_info["prefix"]
        padding = request.headers.get("Add-Padding") == "true"
        self.asked.append((prefix, padding))
        if self.delay:
            await asyncio.sleep(self.delay)
        if self.broken is not None:
            return web.Response(status=self.broken, text="<html>down</html>")
        if self.raw is not None:
            return web.Response(body=self.raw, content_type="text/plain", charset="utf-8")
        lines = [
            f"{digest[5:]}:{count}"
            for password, count in self.leaked.items()
            if (digest := sha1(password)).startswith(prefix)
        ]
        if padding:
            lines += [f"{'0' * 34}{i:01X}:0" for i in range(3)]
        return web.Response(text="\r\n".join(lines))
