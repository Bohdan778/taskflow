"""Connections that wait in the API's pool while the database closes them
(#406): Neon asleep, Postgres restarted."""

import asyncio
import time

import pytest
from sqlalchemy import text

from app.core import database


@pytest.fixture
async def engine():
    """The API's own engine, its pool empty before and after: a pooled
    connection belongs to one test's event loop."""
    await database.engine.dispose(close=False)
    yield database.engine
    await database.engine.dispose()


@pytest.fixture
def pings(monkeypatch, engine) -> list:
    """The pings the pool makes, one item each."""
    made: list = []
    do_ping = engine.dialect.do_ping

    def counted(connection):
        made.append(connection)
        return do_ping(connection)

    monkeypatch.setattr(engine.dialect, "do_ping", counted)
    return made


async def _fill_pool(engine) -> list[int]:
    """Two connections back in the pool; the ids of their server processes."""
    async with engine.connect() as one, engine.connect() as two:
        return [await c.scalar(text("SELECT pg_backend_pid()")) for c in (one, two)]


async def _close_from_the_database(db_engine, pids: list[int]) -> None:
    async with db_engine.connect() as conn:
        for pid in pids:
            assert await conn.scalar(text("SELECT pg_terminate_backend(:pid, 5000)"), {"pid": pid})


def _wait(monkeypatch, seconds: float) -> None:
    now = time.monotonic()
    monkeypatch.setattr(database, "monotonic", lambda: now + seconds)


async def test_connections_closed_while_idle_are_replaced(engine, db_engine, monkeypatch):
    old = await _fill_pool(engine)
    await _close_from_the_database(db_engine, old)
    _wait(monkeypatch, database.PING_AFTER_IDLE_SECONDS + 1)

    new = await _fill_pool(engine)

    assert not set(old) & set(new)


async def test_connections_closed_a_moment_ago_are_replaced(engine, db_engine, pings):
    # Postgres restarted under a busy API: nothing has idled long enough for
    # a ping, but the driver has heard that its connections are closed.
    async with engine.connect() as one, engine.connect() as two:
        connections = [one, two]
        old = [await c.scalar(text("SELECT pg_backend_pid()")) for c in connections]
        drivers = [(await c.get_raw_connection()).driver_connection for c in connections]
    await _close_from_the_database(db_engine, old)
    async with asyncio.timeout(5):
        while not all(d.is_closed() for d in drivers):
            await asyncio.sleep(0.01)

    new = await _fill_pool(engine)

    assert not set(old) & set(new)
    assert pings == []


async def test_connections_that_died_without_a_word_are_replaced(engine, monkeypatch):
    # The driver thinks they are open; only a ping finds out.
    old = await _fill_pool(engine)

    def lost(connection):
        raise ConnectionResetError

    monkeypatch.setattr(engine.dialect, "do_ping", lost)
    _wait(monkeypatch, database.PING_AFTER_IDLE_SECONDS + 1)

    assert not set(old) & set(await _fill_pool(engine))


async def test_a_live_connection_is_kept_after_idling(engine, monkeypatch, pings):
    old = await _fill_pool(engine)
    _wait(monkeypatch, database.PING_AFTER_IDLE_SECONDS + 1)

    assert set(await _fill_pool(engine)) == set(old)
    assert len(pings) == 2


async def test_a_connection_in_use_is_not_pinged(engine, monkeypatch, pings):
    # A ping is three round trips: on a remote database, more than the query.
    await _fill_pool(engine)
    _wait(monkeypatch, database.PING_AFTER_IDLE_SECONDS - 5)

    await _fill_pool(engine)

    assert pings == []
