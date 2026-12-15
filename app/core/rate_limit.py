"""Rate limits (#236): how many times something may happen in a window.

Each limit counts in Redis under a key of its own per identity (an email, a
client address, a user id), with a fixed window: the first hit sets the key
to expire after the window, and every hit within it adds one. Over the limit
the request gets a 429 in the API's error format, with Retry-After (and
details.retry_after) saying in how many seconds the window ends.

Identities are hashed before they become keys, so Redis keeps no emails.

If Redis cannot be reached the limit is skipped and the failure logged with
the exception's class only (its text can carry the Redis URL with its
password): an outage of Redis must not lock every user out of logging in.

The limits and windows come from Settings (RATE_LIMIT_*), read at each
request, and RATE_LIMIT_ENABLED=false turns them all off."""

import hashlib
import logging
from dataclasses import dataclass
from functools import cache
from typing import Any

import redis.asyncio
from fastapi import Request

from app.core.config import settings
from app.core.errors import ApiError

logger = logging.getLogger(__name__)

KEY_PREFIX = "taskflow:ratelimit:"
TIMEOUT: float = 1  # seconds: a slow Redis must not slow logins down much

TOO_MANY_REQUESTS: dict[int | str, dict[str, Any]] = {
    429: {
        "description": "Too many attempts: wait the seconds in the Retry-After header",
        "headers": {"Retry-After": {"schema": {"type": "integer"}}},
    }
}


@dataclass(frozen=True)
class Rule:
    name: str
    limit: int
    window_seconds: int


def login_per_email() -> Rule:
    return Rule(
        "login-email",
        settings.RATE_LIMIT_LOGIN_PER_EMAIL,
        settings.RATE_LIMIT_LOGIN_WINDOW_MINUTES * 60,
    )


def login_per_ip() -> Rule:
    return Rule(
        "login-ip", settings.RATE_LIMIT_LOGIN_PER_IP, settings.RATE_LIMIT_LOGIN_WINDOW_MINUTES * 60
    )


def register_per_ip() -> Rule:
    return Rule(
        "register-ip",
        settings.RATE_LIMIT_REGISTER_PER_IP,
        settings.RATE_LIMIT_REGISTER_WINDOW_MINUTES * 60,
    )


def google_per_user() -> Rule:
    return Rule(
        "google-user",
        settings.RATE_LIMIT_GOOGLE_PER_USER,
        settings.RATE_LIMIT_GOOGLE_WINDOW_MINUTES * 60,
    )


class RateLimited(ApiError):
    def __init__(self, retry_after: int):
        minutes = -(-retry_after // 60)  # rounded up
        when = f"{minutes} minute{'s' if minutes != 1 else ''}"
        super().__init__(
            429, f"Too many attempts. Try again in {when}.", {"retry_after": retry_after}
        )
        self.headers = {"Retry-After": str(retry_after)}


@cache
def redis_client() -> redis.asyncio.Redis:
    """One client per process; tests put a fake one in its place."""
    return redis.asyncio.Redis.from_url(
        settings.REDIS_URL, socket_connect_timeout=TIMEOUT, socket_timeout=TIMEOUT
    )


def client_ip(request: Request) -> str:
    """The address the request came from. Behind a proxy that is the proxy,
    unless uvicorn runs with --proxy-headers and trusts it (#234, #235)."""
    return request.client.host if request.client else "unknown"


def _key(rule: Rule, identity: str) -> str:
    digest = hashlib.sha256(identity.encode()).hexdigest()
    return f"{KEY_PREFIX}{rule.name}:{digest}"


async def hit(rule: Rule, identity: str) -> None:
    """Count one more for `identity`. Raises RateLimited when this one goes
    over the rule's limit within its window."""
    if not settings.RATE_LIMIT_ENABLED:
        return
    key = _key(rule, identity)
    try:
        # One transaction: start the window if there is none, count, and read
        # how long the window has left. INCR keeps the key's TTL.
        async with redis_client().pipeline(transaction=True) as pipe:
            pipe.set(key, 0, ex=rule.window_seconds, nx=True)
            pipe.incr(key)
            pipe.ttl(key)
            _, count, ttl = await pipe.execute()
    except (redis.RedisError, OSError) as e:
        logger.warning("rate limit %s skipped, Redis failed: %s", rule.name, type(e).__name__)
        return
    if count > rule.limit:
        raise RateLimited(max(int(ttl), 1))


async def clear(rule: Rule, identity: str) -> None:
    """Start the count for `identity` again, e.g. after a successful login."""
    if not settings.RATE_LIMIT_ENABLED:
        return
    try:
        await redis_client().delete(_key(rule, identity))
    except (redis.RedisError, OSError) as e:
        logger.warning("rate limit %s not cleared, Redis failed: %s", rule.name, type(e).__name__)
