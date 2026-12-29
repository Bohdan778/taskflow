"""Rate limits (#236): how many times something may happen in a window.

Each limit counts in Redis under a key of its own per identity (an email, a
client address, a user id), with a fixed window: the first hit sets the key
to expire after the window, and every hit within it adds one. Over the limit
the request gets a 429 in the API's error format, with Retry-After (and
details.retry_after) saying in how many seconds the window ends.

A fixed window lets up to twice a limit through around the moment one
window ends and the next begins; for these limits that is acceptable.

Identities are hashed before they become keys, so Redis keeps no emails.

A mark remembers something for a while under a key of its own, such as an
address an email logged in from (#328), and can waive a limit: the request is
still counted, but that limit does not refuse it while the mark is there.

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
from collections.abc import Mapping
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


@dataclass(frozen=True)
class Mark:
    name: str
    lifetime_seconds: int


def login_known_pair() -> Mark:
    """An email logged in from this address before (#328): its owner there
    is not held by the limit of all addresses, which strangers can fill."""
    return Mark("login-known-email-ip", settings.RATE_LIMIT_LOGIN_KNOWN_DAYS * 86400)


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


def ai_key_per_user() -> Rule:
    """Saving an AI provider key (#33): each save asks the provider."""
    return Rule(
        "ai-key-user",
        settings.RATE_LIMIT_AI_KEY_PER_USER,
        settings.RATE_LIMIT_AI_KEY_WINDOW_MINUTES * 60,
    )


def ai_chat_per_user() -> Rule:
    """Questions to the assistant (#37), with either key: each asks a model.
    The chat's route (#36) counts it before start_question."""
    return Rule(
        "ai-chat-user",
        settings.RATE_LIMIT_AI_CHAT_PER_USER,
        settings.RATE_LIMIT_AI_CHAT_WINDOW_MINUTES * 60,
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


def verify_resend_per_user() -> Rule:
    """Send again of the email confirmation (#208)."""
    return Rule(
        "verify-resend-user",
        settings.RATE_LIMIT_VERIFY_RESEND_PER_USER,
        settings.RATE_LIMIT_MAIL_WINDOW_MINUTES * 60,
    )


def verify_resend_per_user_per_day() -> Rule:
    return Rule("verify-resend-user-day", settings.RATE_LIMIT_VERIFY_RESEND_PER_USER_PER_DAY, 86400)


def password_reset_per_email() -> Rule:
    """Forgot password (#208), per email asked for, registered or not."""
    return Rule(
        "password-reset-email",
        settings.RATE_LIMIT_PASSWORD_RESET_PER_EMAIL,
        settings.RATE_LIMIT_MAIL_WINDOW_MINUTES * 60,
    )


def password_reset_per_ip() -> Rule:
    return Rule(
        "password-reset-ip",
        settings.RATE_LIMIT_PASSWORD_RESET_PER_IP,
        settings.RATE_LIMIT_MAIL_WINDOW_MINUTES * 60,
    )


def passkey_start_per_ip() -> Rule:
    """Passkey ceremonies started from one address (#211)."""
    return Rule(
        "passkey-start-ip",
        settings.RATE_LIMIT_PASSKEY_START_PER_IP,
        settings.RATE_LIMIT_LOGIN_WINDOW_MINUTES * 60,
    )


def passkey_register_per_user() -> Rule:
    """Passkeys a user starts adding (#211)."""
    return Rule(
        "passkey-register-user",
        settings.RATE_LIMIT_PASSKEY_REGISTER_PER_USER,
        settings.RATE_LIMIT_PASSKEY_REGISTER_WINDOW_MINUTES * 60,
    )


def mfa_code_per_user() -> Rule:
    """Codes of the authenticator app or backup codes a signed-in user types
    in Settings (#210): turning two-step login on or off, new backup codes."""
    return Rule(
        "mfa-code-user",
        settings.RATE_LIMIT_MFA_CODE_PER_USER,
        settings.RATE_LIMIT_PASSWORD_CHANGE_WINDOW_MINUTES * 60,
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


def _key(rule: Rule | Mark, identity: str) -> str:
    digest = hashlib.sha256(identity.encode()).hexdigest()
    return f"{KEY_PREFIX}{rule.name}:{digest}"


async def hit(
    *checks: tuple[Rule, str], waive: Mapping[Rule, tuple[Mark, str]] | None = None
) -> None:
    """Count one more for each (rule, identity), all in one transaction.
    Raises RateLimited when any of them goes over its rule's limit within its
    window, with the longest wait among those that did. A rule in `waive`
    is counted all the same, but refuses nothing while its (mark, identity)
    is there; the marks are read in the same round trip."""
    if not settings.RATE_LIMIT_ENABLED or not checks:
        return
    keys = [(_key(rule, identity), rule) for rule, identity in checks]
    waivers = list((waive or {}).items())
    try:
        # Per key: start the window if there is none, count, and read how
        # long the window has left. INCR keeps the key's TTL.
        async with redis_client().pipeline(transaction=True) as pipe:
            for key, rule in keys:
                pipe.set(key, 0, ex=rule.window_seconds, nx=True)
                pipe.incr(key)
                pipe.ttl(key)
            for _, (mark, identity) in waivers:
                pipe.exists(_key(mark, identity))
            replies = await pipe.execute()
        marked = replies[3 * len(keys) :]
        waived = {rule for (rule, _), there in zip(waivers, marked, strict=True) if there}
        waits = []
        for i, (key, rule) in enumerate(keys):
            count, ttl = replies[3 * i + 1], replies[3 * i + 2]
            if ttl < 0:
                # A key without an expiry would refuse its identity for ever.
                await redis_client().expire(key, rule.window_seconds)
                ttl = rule.window_seconds
            if count > rule.limit and rule not in waived:
                waits.append(max(int(ttl), 1))
    except Exception as e:  # any failure to count lets the request through
        names = ", ".join(rule.name for rule, _ in checks)
        logger.warning("rate limit %s skipped, Redis failed: %s", names, type(e).__name__)
        return
    if waits:
        raise RateLimited(max(waits))


async def clear(*checks: tuple[Rule, str], remember: tuple[Mark, str] | None = None) -> None:
    """Start the counts of each (rule, identity) again, e.g. after a
    successful login, and set the (mark, identity) of `remember` for its
    lifetime from now, all in one round trip."""
    if not settings.RATE_LIMIT_ENABLED or not (checks or remember):
        return
    try:
        async with redis_client().pipeline(transaction=True) as pipe:
            if checks:
                pipe.delete(*(_key(rule, identity) for rule, identity in checks))
            if remember:
                mark, identity = remember
                pipe.set(_key(mark, identity), 1, ex=mark.lifetime_seconds)
            await pipe.execute()
    except Exception as e:  # the counts then end with their windows
        names = ", ".join(
            [rule.name for rule, _ in checks] + ([remember[0].name] if remember else [])
        )
        logger.warning("rate limit %s not cleared, Redis failed: %s", names, type(e).__name__)
