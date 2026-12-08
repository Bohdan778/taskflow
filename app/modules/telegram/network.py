"""How the bot process reaches api.telegram.org (#163).

On some Windows machines the system resolver answers 127.0.0.2 for
api.telegram.org when asked for any family or with AI_ADDRCONFIG, which is
how aiohttp's default ThreadedResolver asks (the default while aiodns is not
installed), so the bot cannot connect. Asked for IPv4 alone,
without flags, the same resolver gives the real address. TELEGRAM_FORCE_IPV4
turns that lookup on; by default the bot uses aiohttp's own resolver."""

import asyncio
import socket

from aiogram.client.session.aiohttp import AiohttpSession
from aiohttp.abc import AbstractResolver, ResolveResult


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


def create_bot_session(*, force_ipv4: bool) -> AiohttpSession:
    session = AiohttpSession()
    if force_ipv4:
        # aiogram builds its TCPConnector from these arguments; it has no
        # public option for the resolver (aiogram 3.34). Setting a proxy on
        # the session replaces these arguments and drops the resolver.
        session._connector_init["resolver"] = IPv4Resolver()
    return session
