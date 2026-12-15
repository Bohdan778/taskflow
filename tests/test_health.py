"""Health checks (#229): GET /health says the API process is alive, GET
/health/ready whether the database, Redis and the worker are usable."""

import asyncio
import re
import time

import fakeredis
import pytest_asyncio
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine

from app import worker
from app.core.config import settings
from app.core.database import get_session
from app.main import app
from app.modules.health import service as health_service

READY = "/health/ready"


@pytest_asyncio.fixture
async def fake_redis(monkeypatch):
    """An in-memory Redis for the readiness checks; `.server` is shared with
    the sync client the worker writes its heartbeat with."""
    server = fakeredis.FakeServer()
    redis = fakeredis.FakeAsyncRedis(server=server)
    redis.server = server
    monkeypatch.setattr(
        health_service, "redis_client", lambda: fakeredis.FakeAsyncRedis(server=server)
    )
    yield redis
    await redis.aclose()


async def _beat(redis) -> None:
    await redis.set(health_service.HEARTBEAT_KEY, 1, ex=health_service.HEARTBEAT_TTL)


async def test_health_is_ok_without_auth_or_details(client):
    r = await client.get("/health")
    assert r.status_code == 200
    assert r.json() == {"status": "ok"}


async def test_ready_when_database_redis_and_worker_are_up(client, fake_redis):
    await _beat(fake_redis)
    r = await client.get(READY)
    assert r.status_code == 200
    assert r.json() == {
        "status": "ok",
        "checks": {"database": "ok", "redis": "ok", "worker": "ok"},
    }


async def test_not_ready_without_worker_heartbeat(client, fake_redis):
    r = await client.get(READY)
    assert r.status_code == 503
    assert r.json() == {
        "status": "fail",
        "checks": {"database": "ok", "redis": "ok", "worker": "fail"},
    }


async def test_not_ready_when_redis_is_down(client, monkeypatch, caplog):
    # A real client on a port nothing listens on: connection refused.
    monkeypatch.setattr(settings, "REDIS_URL", "redis://127.0.0.1:1/0")
    r = await client.get(READY)
    assert r.status_code == 503
    assert r.json()["checks"] == {"database": "ok", "redis": "fail", "worker": "fail"}
    # Refused at once on Linux (ConnectionError), a timeout on Windows: the
    # class is logged either way, the address is not.
    assert re.search(r"readiness check redis failed: \w+Error", caplog.text)
    assert "127.0.0.1" not in r.text
    assert "127.0.0.1" not in caplog.text


async def test_not_ready_when_database_is_down(client, fake_redis):
    await _beat(fake_redis)
    engine = create_async_engine("postgresql+asyncpg://who:secret@127.0.0.1:1/nowhere")

    async def unreachable_session():
        async with async_sessionmaker(engine)() as session:
            yield session

    app.dependency_overrides[get_session] = unreachable_session
    try:
        r = await client.get(READY)
    finally:
        await engine.dispose()
    assert r.status_code == 503
    assert r.json()["checks"] == {"database": "fail", "redis": "ok", "worker": "ok"}
    assert "secret" not in r.text


class _HungRedis:
    """A Redis client whose commands never answer."""

    async def ping(self):
        await asyncio.Event().wait()

    async def exists(self, *_):
        await asyncio.Event().wait()

    async def aclose(self):
        pass


async def test_a_hung_check_fails_within_the_timeout(client, monkeypatch):
    monkeypatch.setattr(health_service, "CHECK_TIMEOUT", 0.2)
    monkeypatch.setattr(health_service, "redis_client", _HungRedis)
    started = time.monotonic()
    r = await client.get(READY)
    assert r.status_code == 503
    assert r.json()["checks"] == {"database": "ok", "redis": "fail", "worker": "fail"}
    assert time.monotonic() - started < 1.5


# --- the worker's heartbeat ------------------------------------------------


async def test_worker_heartbeat_makes_the_worker_ready(client, fake_redis, monkeypatch):
    monkeypatch.setattr(
        health_service, "sync_redis_client", lambda: fakeredis.FakeRedis(server=fake_redis.server)
    )
    worker.heartbeat()
    assert 0 < await fake_redis.ttl(health_service.HEARTBEAT_KEY) <= health_service.HEARTBEAT_TTL
    r = await client.get(READY)
    assert r.json()["checks"]["worker"] == "ok"


def test_heartbeat_runs_more_often_than_it_expires():
    entry = worker.celery_app.conf.beat_schedule["worker-heartbeat"]
    assert entry["task"] == "worker.heartbeat"
    assert entry["schedule"] == health_service.HEARTBEAT_INTERVAL.total_seconds()
    assert entry["options"] == {"expires": health_service.HEARTBEAT_INTERVAL.total_seconds()}
    assert 2 * entry["schedule"] < health_service.HEARTBEAT_TTL
