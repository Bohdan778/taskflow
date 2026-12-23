"""How the bot and the worker reach api.telegram.org (#163, #397).

On some Windows machines the system resolver answers 127.0.0.2 for
api.telegram.org when asked for any family or with AI_ADDRCONFIG, which is
how aiohttp's default ThreadedResolver asks (the default while aiodns is not
installed), so the bot cannot connect. Asked for IPv4 alone,
without flags, the same resolver gives the real address. TELEGRAM_FORCE_IPV4
turns that lookup on; by default the bot uses aiohttp's own resolver.

Now and then a new connection to Telegram stalls for many seconds while the
next one opens at once (#397): RetryingConnector gives up on it early and
tries again, and an idle connection is kept longer than aiohttp's 15 s, so
fewer replies need a new one."""

import asyncio
import logging
import socket

import attr
from aiogram import Bot
from aiogram.client.session.aiohttp import AiohttpSession
from aiohttp import ClientRequest, ClientTimeout, TCPConnector
from aiohttp.abc import AbstractResolver, ResolveResult
from aiohttp.connector import Connection
from aiohttp.tracing import Trace

from app.core.config import settings

logger = logging.getLogger(__name__)

# How long a connect (TCP and TLS) may take before another is tried, and how
# many are cut short like that. The one after them has the request's whole
# timeout, so a network that is always slower than this still gets through.
CONNECT_TIMEOUT = 3.0
SHORT_CONNECTS = 2
# How long an idle connection is kept. Below what Telegram keeps it for (still
# open after 240 s, measured 2026-12-23): a request on a connection Telegram has
# just closed fails, and is not repeated.
KEEPALIVE_SECONDS = 60.0


class IPv4Resolver(AbstractResolver):
    """Resolves names to IPv4 addresses only, with no getaddrinfo flags."""

    async def resolve(
        self, host: str, port: int = 0, family: socket.AddressFamily = socket.AF_INET
    ) -> list[ResolveResult]:
        infos = await asyncio.get_running_loop().getaddrinfo(
            host, port, family=socket.AF_INET, type=socket.SOCK_STREAM, flags=0
        )
        return [
            ResolveResult(
                hostname=host,
                # An AF_INET sockaddr is (host, port); typeshed types it loosely.
                host=str(address[0]),
                port=int(address[1]),
                family=socket.AF_INET,
                proto=proto,
                flags=socket.AI_NUMERICHOST | socket.AI_NUMERICSERV,
            )
            for _, _, proto, _, address in infos
        ]

    async def close(self) -> None:
        pass


class RetryingConnector(TCPConnector):
    """Tries a stalled connect again. Only the connect: nothing has been sent
    yet, so no message can go out twice."""

    async def connect(
        self, req: ClientRequest, traces: list[Trace], timeout: ClientTimeout
    ) -> Connection:
        short = attr.evolve(timeout, sock_connect=CONNECT_TIMEOUT)
        for _ in range(SHORT_CONNECTS):
            try:
                return await super().connect(req, traces, short)
            except TimeoutError:
                logger.info("No connection to %s in %s s, trying again", req.host, CONNECT_TIMEOUT)
        return await super().connect(req, traces, timeout)


def create_bot_session(*, force_ipv4: bool) -> AiohttpSession:
    session = AiohttpSession()
    # aiogram builds its connector from this class and these arguments; it has
    # no public option for them (aiogram 3.34). Setting a proxy on the session
    # replaces them all.
    session._connector_type = RetryingConnector
    session._connector_init["keepalive_timeout"] = KEEPALIVE_SECONDS
    if force_ipv4:
        session._connector_init["resolver"] = IPv4Resolver()
    return session


def make_bot() -> Bot:
    """A bot to send messages with, for one job: whoever makes it closes its
    session. Only while settings.telegram_enabled."""
    assert settings.TELEGRAM_BOT_TOKEN is not None
    return Bot(
        settings.TELEGRAM_BOT_TOKEN,
        session=create_bot_session(force_ipv4=settings.TELEGRAM_FORCE_IPV4),
    )
