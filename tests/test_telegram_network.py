"""The bot's opt-in IPv4-only resolver (#163). No database needed."""

import socket

import pytest
from aiohttp.resolver import DefaultResolver

from app.core.config import Settings
from app.modules.telegram.network import IPv4Resolver, create_bot_session


def test_force_ipv4_is_off_by_default_and_reads_from_env():
    assert Settings(_env_file=None).TELEGRAM_FORCE_IPV4 is False
    assert Settings(_env_file=None, TELEGRAM_FORCE_IPV4="true").TELEGRAM_FORCE_IPV4 is True


async def test_resolver_asks_for_ipv4_without_addrconfig(monkeypatch):
    calls = []

    def fake_getaddrinfo(host, port, family=0, type=0, proto=0, flags=0):
        calls.append((host, port, family, flags))
        return [(socket.AF_INET, socket.SOCK_STREAM, 6, "", ("149.154.166.110", port))]

    monkeypatch.setattr(socket, "getaddrinfo", fake_getaddrinfo)

    result = await IPv4Resolver().resolve("api.telegram.org", 443, socket.AF_UNSPEC)

    # AF_UNSPEC or AI_ADDRCONFIG is what returns 127.0.0.2 on the affected machine.
    assert calls == [("api.telegram.org", 443, socket.AF_INET, 0)]
    assert [(r["hostname"], r["host"], r["port"], r["family"]) for r in result] == [
        ("api.telegram.org", "149.154.166.110", 443, socket.AF_INET)
    ]


async def test_resolver_raises_gaierror_when_name_does_not_resolve(monkeypatch):
    def fake_getaddrinfo(*args, **kwargs):
        raise socket.gaierror(11001, "getaddrinfo failed")

    monkeypatch.setattr(socket, "getaddrinfo", fake_getaddrinfo)

    # aiohttp turns gaierror into ClientConnectorDNSError; an empty list
    # would surface as a vaguer "no address" error.
    with pytest.raises(socket.gaierror):
        await IPv4Resolver().resolve("nowhere.invalid", 443)


async def test_session_uses_ipv4_resolver_only_when_forced():
    forced = create_bot_session(force_ipv4=True)
    default = create_bot_session(force_ipv4=False)
    try:
        forced_resolver = (await forced.create_session()).connector._resolver
        default_resolver = (await default.create_session()).connector._resolver
    finally:
        await forced.close()
        await default.close()

    assert isinstance(forced_resolver, IPv4Resolver)
    assert not isinstance(default_resolver, IPv4Resolver)
    assert isinstance(default_resolver, DefaultResolver)
