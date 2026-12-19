"""Rate limits (#236): how many times something may happen in a window.

Each limit counts in Redis under a key of its own per identity (an email, a
client address, a user id), with a fixed window: the first hit sets the key
to expire after the window, and every hit within it adds one. Over the limit
the request gets a 429 in the API's error format, with Retry-After (and
details.retry_after) saying in how many seconds the window ends.

A fixed window lets up to twice a limit through around the moment one
window ends and the next begins; for these limits that is acceptable.

Identities are hashed before they become keys, so Redis keeps no emails.

If counting fails in any way (Redis down or slow, a timeout) the limit is
skipped and the failure logged with the exception's class only (its text can
carry the Redis URL with its password): an outage of Redis must not lock
every user out of logging in. All the limits of one request are counted in
one round trip, so a slow Redis delays a request by TIMEOUT at most.

The limits and windows come from Settings (RATE_LIMIT_*), read at each
request, and RATE_LIMIT_ENABLED=false turns them all off."""

import asyncio
import hashlib
import logging
from dataclasses import dataclass
from typing import Any
from weakref import WeakKeyDictionary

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


def login_per_email_and_ip() -> Rule:
    return Rule(
        "login-email-ip",
        settings.RATE_LIMIT_LOGIN_PER_EMAIL_AND_IP,
        settings.RATE_LIMIT_LOGIN_WINDOW_MINUTES * 60,
    )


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


def password_change_per_user() -> Rule:
    return Rule(
        "password-change-user",
        settings.RATE_LIMIT_PASSWORD_CHANGE_PER_USER,
        settings.RATE_LIMIT_PASSWORD_CHANGE_WINDOW_MINUTES * 60,
    )


def upload_per_user() -> Rule:
    return Rule(
        "upload-user",
        settings.RATE_LIMIT_UPLOAD_PER_USER,
        settings.RATE_LIMIT_UPLOAD_WINDOW_MINUTES * 60,
    )


class RateLimited(ApiError):
    def __init__(self, retry_after: int):
        minutes = -(-retry_after // 60)  # rounded up
        when = f"{minutes} minute{'s' if minutes != 1 else ''}"
        super().__init__(
            429, f"Too many attempts. Try again in {when}.", {"retry_after": retry_after}
        )
        self.headers = {"Retry-After": str(retry_after)}


_clients: WeakKeyDictionary[asyncio.AbstractEventLoop, redis.asyncio.Redis] = WeakKeyDictionary()


def _loop_client() -> redis.asyncio.Redis:
    """The client of the running event loop: an asyncio client works only
    in the loop it connected in, and uvicorn runs one per process."""
    loop = asyncio.get_running_loop()
    client = _clients.get(loop)
    if client is None:
        client = redis.asyncio.Redis.from_url(
            settings.REDIS_URL, socket_connect_timeout=TIMEOUT, socket_timeout=TIMEOUT
        )
        _clients[loop] = client
    return client


def redis_client() -> redis.asyncio.Redis:
    """Tests put a fake Redis in its place."""
    return _loop_client()


def client_ip(request: Request) -> str:
    """The address the request came from. Behind a proxy that is the proxy,
    unless uvicorn runs with --proxy-headers and trusts it (#234, #235)."""
    return request.client.host if request.client else "unknown"


def _key(rule: Rule, identity: str) -> str:
    digest = hashlib.sha256(identity.encode()).hexdigest()
    return f"{KEY_PREFIX}{rule.name}:{digest}"


async def hit(*checks: tuple[Rule, str]) -> None:
    """Count one more for each (rule, identity), all in one transaction.
    Raises RateLimited when any of them goes over its rule's limit within its
    window, with the longest wait among those that did."""
    if not settings.RATE_LIMIT_ENABLED or not checks:
        return
    keys = [(_key(rule, identity), rule) for rule, identity in checks]
    try:
        # Per key: start the window if there is none, count, and read how
        # long the window has left. INCR keeps the key's TTL.
        async with redis_client().pipeline(transaction=True) as pipe:
            for key, rule in keys:
                pipe.set(key, 0, ex=rule.window_seconds, nx=True)
                pipe.incr(key)
                pipe.ttl(key)
            replies = await pipe.execute()
        waits = []
        for i, (key, rule) in enumerate(keys):
            count, ttl = replies[3 * i + 1], replies[3 * i + 2]
            if ttl < 0:
                # A key without an expiry would refuse its identity for ever.
                await redis_client().expire(key, rule.window_seconds)
                ttl = rule.window_seconds
            if count > rule.limit:
                waits.append(max(int(ttl), 1))
    except Exception as e:  # any failure to count lets the request through
        names = ", ".join(rule.name for rule, _ in checks)
        logger.warning("rate limit %s skipped, Redis failed: %s", names, type(e).__name__)
        return
    if waits:
        raise RateLimited(max(waits))


async def clear(*checks: tuple[Rule, str]) -> None:
    """Start the counts of each (rule, identity) again, in one round trip,
    e.g. after a successful login."""
    if not settings.RATE_LIMIT_ENABLED or not checks:
        return
    try:
        await redis_client().delete(*(_key(rule, identity) for rule, identity in checks))
    except Exception as e:  # the counts then end with their windows
        names = ", ".join(rule.name for rule, _ in checks)
        logger.warning("rate limit %s not cleared, Redis failed: %s", names, type(e).__name__)
