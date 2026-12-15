"""Health checks (#229).

Readiness runs three checks at once, each bounded by CHECK_TIMEOUT, so a
dependency that accepts a connection and never answers cannot hang the
probe. One exception: when a database query is cancelled, SQLAlchemy closes
its connection with asyncpg's graceful close, which waits up to 2 s more, so
against a database that keeps the connection open and never answers, the
probe takes up to CHECK_TIMEOUT + 2 s (still a 503). The checks: the
database answers SELECT 1, Redis answers PING, and the worker's
heartbeat key exists. The worker writes that key every HEARTBEAT_INTERVAL
from a beat task (app/worker.py) with a TTL of HEARTBEAT_TTL, so it is there
only while the worker keeps taking tasks off the queue.

A failed check is logged with its name and the exception's class only: the
text of a connection error can carry the URL, and with it a password."""

import asyncio
import logging
import time
from collections.abc import Awaitable
from datetime import timedelta

import redis
import redis.asyncio
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings

logger = logging.getLogger(__name__)

CHECK_TIMEOUT: float = 2  # seconds, per check
HEARTBEAT_KEY = "taskflow:worker:heartbeat"
HEARTBEAT_INTERVAL = timedelta(seconds=30)
HEARTBEAT_TTL = 90  # seconds: three missed beats


def redis_client() -> redis.asyncio.Redis:
    return redis.asyncio.Redis.from_url(
        settings.REDIS_URL, socket_connect_timeout=CHECK_TIMEOUT, socket_timeout=CHECK_TIMEOUT
    )


def sync_redis_client() -> redis.Redis:
    """For the worker, whose Celery tasks are synchronous."""
    return redis.Redis.from_url(
        settings.REDIS_URL, socket_connect_timeout=CHECK_TIMEOUT, socket_timeout=CHECK_TIMEOUT
    )


async def _database(session: AsyncSession) -> bool:
    return await session.scalar(text("SELECT 1")) == 1


async def _redis(client: redis.asyncio.Redis) -> bool:
    return bool(await client.ping())


async def _worker(client: redis.asyncio.Redis) -> bool:
    return await client.exists(HEARTBEAT_KEY) == 1


async def _check(name: str, check: Awaitable[bool]) -> bool:
    try:
        ok = await asyncio.wait_for(check, CHECK_TIMEOUT)
    except Exception as e:  # any failure, timeout included, means not ready
        logger.warning("readiness check %s failed: %s", name, type(e).__name__)
        return False
    if not ok:
        logger.warning("readiness check %s failed", name)
    return ok


async def readiness(session: AsyncSession) -> dict[str, bool]:
    """Whether the database, Redis and the worker are usable, by check name."""
    client = redis_client()
    try:
        database, redis_ok, worker = await asyncio.gather(
            _check("database", _database(session)),
            _check("redis", _redis(client)),
            _check("worker", _worker(client)),
        )
    finally:
        await client.aclose()
    return {"database": database, "redis": redis_ok, "worker": worker}


def record_heartbeat(client: redis.Redis) -> None:
    """Say that the worker is taking tasks: the key lives HEARTBEAT_TTL."""
    client.set(HEARTBEAT_KEY, int(time.time()), ex=HEARTBEAT_TTL)
