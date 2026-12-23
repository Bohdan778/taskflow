"""How the bot's requests survive a stalled connection to Telegram (#397).
No database needed: a local server answers as the Bot API. Only the TCP
connect is replaced, to stall the way it does on the way to Telegram."""

import asyncio

import aiohappyeyeballs
import pytest
from aiogram import Bot
from aiogram.client.telegram import TelegramAPIServer
from aiogram.exceptions import TelegramNetworkError
from aiohttp import web
from aiohttp.test_utils import TestServer

from app.modules.telegram import network


class BotApi:
    """Answers every method with true, after `delay` seconds."""

    def __init__(self) -> None:
        self.requests = 0
        self.connections: set[int] = set()
        self.delay = 0.0

    async def handle(self, request: web.Request) -> web.Response:
        self.requests += 1
        assert request.transport is not None
        self.connections.add(request.transport.get_extra_info("peername")[1])
        await asyncio.sleep(self.delay)
        return web.json_response({"ok": True, "result": True})


@pytest.fixture
async def api():
    api = BotApi()
    app = web.Application()
    app.router.add_post("/{tail:.*}", api.handle)
    async with TestServer(app) as server:
        api.url = str(server.make_url("/")).rstrip("/")
        yield api


@pytest.fixture
async def bot(api):
    session = network.create_bot_session(force_ipv4=False)
    session.api = TelegramAPIServer.from_base(api.url)
    async with Bot("42:test-token", session=session) as bot:
        yield bot


async def typing(bot: Bot, **kwargs) -> bool:
    return await bot.send_chat_action(777, "typing", **kwargs)


def slow_connects(monkeypatch, *delays: float) -> list[float]:
    """The first connects take `delays` seconds; the ones after them, none.
    Returns the list each connect is added to."""
    connect = aiohappyeyeballs.start_connection
    started: list[float] = []

    async def start_connection(*args, **kwargs):
        delay = delays[len(started)] if len(started) < len(delays) else 0
        started.append(delay)
        await asyncio.sleep(delay)
        return await connect(*args, **kwargs)

    monkeypatch.setattr(aiohappyeyeballs, "start_connection", start_connection)
    return started


async def test_a_stalled_connect_is_given_up_and_tried_again(api, bot, monkeypatch):
    monkeypatch.setattr(network, "CONNECT_TIMEOUT", 0.1)
    connects = slow_connects(monkeypatch, 60)

    async with asyncio.timeout(5):
        assert await typing(bot)

    assert len(connects) == 2
    assert api.requests == 1


async def test_the_last_connect_is_not_cut_short(api, bot, monkeypatch):
    """A network where every connect takes longer than CONNECT_TIMEOUT still
    gets through, as it did before there was one."""
    monkeypatch.setattr(network, "CONNECT_TIMEOUT", 0.1)
    connects = slow_connects(monkeypatch, *[0.5] * 10)

    async with asyncio.timeout(5):
        await typing(bot)

    assert len(connects) == 3
    assert api.requests == 1


async def test_a_request_that_was_sent_is_not_repeated(api, bot, monkeypatch):
    """Telegram may have acted on it: a repeat could send a message twice."""
    monkeypatch.setattr(network, "CONNECT_TIMEOUT", 0.1)
    api.delay = 60

    with pytest.raises(TelegramNetworkError):
        await typing(bot, request_timeout=1)

    assert api.requests == 1


@pytest.mark.parametrize(("keepalive", "connections"), [(30, 1), (0.1, 2)])
async def test_an_idle_connection_is_kept_for_keepalive_seconds(
    api, bot, monkeypatch, keepalive, connections
):
    monkeypatch.setattr(network, "KEEPALIVE_SECONDS", keepalive)
    session = network.create_bot_session(force_ipv4=False)
    session.api = bot.session.api
    async with Bot("42:test-token", session=session) as other:
        await typing(other)
        await asyncio.sleep(0.5)
        await typing(other)

    assert len(api.connections) == connections
