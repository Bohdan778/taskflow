"""Google's OAuth 2.0 server (#38), the events of the user's primary
calendar (#39) and signing in with Google (#209, OpenID Connect): the
adapter that knows their addresses, parameters and answers. Tokens, codes
and the client secret are never logged: of a refusal, only Google's error
code is.

Errors: GoogleError is one that may pass (no answer, 5xx, a rate limit), so
the request is worth sending again later. Its subclasses are not."""

import base64
import hashlib
import hmac
import re
import time
from dataclasses import dataclass
from typing import Any
from urllib.parse import urlencode

import aiohttp
import jwt

from app.core.config import settings
from app.modules.integrations.models import EMAIL_MAX

AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth"
TOKEN_URL = "https://oauth2.googleapis.com/token"
REVOKE_URL = "https://oauth2.googleapis.com/revoke"
# The keys Google signs ID tokens with (#209), which it changes every few days.
CERTS_URL = "https://www.googleapis.com/oauth2/v3/certs"
ISSUERS = ("https://accounts.google.com", "accounts.google.com")
GMAIL_DOMAINS = ("@gmail.com", "@googlemail.com")
EVENTS_URL = "https://www.googleapis.com/calendar/v3/calendars/primary/events"
# Events on the calendars the user owns: the narrowest scope that can write to
# their main calendar. Not the calendars others share with them.
EVENTS_SCOPE = "https://www.googleapis.com/auth/calendar.events.owned"
_TIMEOUT = aiohttp.ClientTimeout(total=10)


class GoogleError(Exception):
    """Google did not answer, or answered something unexpected."""


class CodeRefused(GoogleError):
    """The authorization code is wrong, used or expired."""


class AccessRevoked(GoogleError):
    """The refresh token no longer works, or the calendar permission is gone:
    the user has to connect again."""


class Refused(GoogleError):
    """Google refused the request as it is: sending it again will not help."""


class InvalidIdToken(Refused):
    """The ID token of a sign-in is not one Google made for this sign-in:
    a bad signature, another client's, expired, or another nonce (#209)."""


class IdUnusable(GoogleError):
    """The event id is taken by an event deleted in Google, which Google
    neither updates nor gives the id away again: write under a new id."""


# 403 reasons that pass: "not so fast", or the Calendar API is switched off
# in Google Cloud, which the server's admin can switch on.
_PASSING_403 = frozenset(
    {
        "rateLimitExceeded",
        "userRateLimitExceeded",
        "quotaExceeded",
        "dailyLimitExceeded",
        "accessNotConfigured",
    }
)
# 403 reasons that mean the token no longer carries the calendar permission.
_NO_PERMISSION = frozenset({"insufficientPermissions", "ACCESS_TOKEN_SCOPE_INSUFFICIENT"})


@dataclass(frozen=True)
class GoogleGrant:
    refresh_token: str
    account_id: str  # the same for this account every time
    email: str | None
    can_edit_events: bool  # False if the user unticked the calendar


@dataclass(frozen=True)
class GoogleIdentity:
    """Who signed in with Google (#209), from a verified ID token."""

    account_id: str  # "sub": the same for this account every time
    email: str | None  # in lower case; None if Google gave none that fits
    email_verified: bool  # Google says the account owns the address
    # Whether Google is the authority for the address: a Gmail address, or
    # one of a Google Workspace domain (the "hd" claim). Of any other address
    # Google checked once that the account received mail there, which can be
    # long ago: the mailbox may belong to someone else by now.
    email_authoritative: bool


def _challenge(verifier: str) -> str:
    digest = hashlib.sha256(verifier.encode()).digest()
    return base64.urlsafe_b64encode(digest).rstrip(b"=").decode()


def authorization_url(state: str, verifier: str) -> str:
    """Google's page where the user picks an account and agrees. `verifier`
    is the PKCE secret exchange_code must bring to use the code."""
    query = {
        "client_id": settings.GOOGLE_CLIENT_ID,
        "redirect_uri": settings.GOOGLE_REDIRECT_URI,
        "response_type": "code",
        "scope": f"openid email {EVENTS_SCOPE}",
        "state": state,
        "code_challenge": _challenge(verifier),
        "code_challenge_method": "S256",
        # A refresh token comes only with offline access, and after the first
        # time only if the user is asked again.
        "access_type": "offline",
        "prompt": "select_account consent",
    }
    return f"{AUTH_URL}?{urlencode(query)}"


async def exchange_code(code: str, verifier: str) -> GoogleGrant:
    status, answer = await _post(
        TOKEN_URL,
        {
            "grant_type": "authorization_code",
            "code": code,
            "code_verifier": verifier,
            "client_id": settings.GOOGLE_CLIENT_ID,
            "client_secret": settings.GOOGLE_CLIENT_SECRET,
            "redirect_uri": settings.GOOGLE_REDIRECT_URI,
        },
    )
    if answer.get("error") == "invalid_grant":
        raise CodeRefused("invalid_grant")
    if status != 200:
        raise GoogleError(f"token request: HTTP {status}, {answer.get('error', 'no error code')}")
    account = _claims(answer.get("id_token"))
    email = account.get("email")
    return GoogleGrant(
        refresh_token=_text(answer, "refresh_token"),
        account_id=_text(account, "sub"),
        email=email if isinstance(email, str) and len(email) <= EMAIL_MAX else None,
        can_edit_events=EVENTS_SCOPE in _text(answer, "scope").split(),
    )


def login_url(state: str, verifier: str, nonce: str) -> str:
    """Google's page where the user picks the account to sign in with
    (#209): only the basic scopes, which Google does not have to verify,
    and no refresh token, so nothing of the account is kept but who it is.
    The calendar stays a consent of its own, in Settings."""
    query = {
        "client_id": settings.GOOGLE_CLIENT_ID,
        "redirect_uri": settings.GOOGLE_LOGIN_REDIRECT_URI,
        "response_type": "code",
        "scope": "openid email profile",
        "state": state,
        "nonce": nonce,
        "code_challenge": _challenge(verifier),
        "code_challenge_method": "S256",
        "access_type": "online",
        "prompt": "select_account",
    }
    return f"{AUTH_URL}?{urlencode(query)}"


async def exchange_login_code(code: str, verifier: str, nonce: str) -> GoogleIdentity:
    """Who signed in, from the ID token Google gives for the code (#209),
    checked in full: Google's signature, this client as the audience,
    Google as the issuer, not expired, and the nonce of this sign-in. Raises
    CodeRefused, InvalidIdToken, or GoogleError."""
    status, answer = await _post(
        TOKEN_URL,
        {
            "grant_type": "authorization_code",
            "code": code,
            "code_verifier": verifier,
            "client_id": settings.GOOGLE_CLIENT_ID,
            "client_secret": settings.GOOGLE_CLIENT_SECRET,
            "redirect_uri": settings.GOOGLE_LOGIN_REDIRECT_URI,
        },
    )
    if answer.get("error") == "invalid_grant":
        raise CodeRefused("invalid_grant")
    if status != 200:
        raise GoogleError(f"token request: HTTP {status}, {answer.get('error', 'no error code')}")
    claims = await verify_id_token(_text(answer, "id_token"), nonce)
    email = claims.get("email")
    fits = isinstance(email, str) and 0 < len(email) <= EMAIL_MAX and "@" in email
    return GoogleIdentity(
        account_id=_text(claims, "sub"),
        email=email.lower() if fits else None,  # type: ignore[union-attr]
        email_verified=claims.get("email_verified") is True and fits,
        email_authoritative=fits
        and (
            email.lower().endswith(GMAIL_DOMAINS)  # type: ignore[union-attr]
            or (isinstance(claims.get("hd"), str) and bool(claims["hd"]))
        ),
    )


async def verify_id_token(id_token: str, nonce: str) -> dict[str, Any]:
    """The claims of an ID token Google signed for this client and this
    sign-in. Raises InvalidIdToken, or GoogleError if Google's keys cannot
    be had."""
    try:
        kid = jwt.get_unverified_header(id_token).get("kid")
    except jwt.PyJWTError as exc:
        raise InvalidIdToken("id_token: not a JWT") from exc
    key = await _signing_key(kid if isinstance(kid, str) else "")
    try:
        claims = jwt.decode(
            id_token,
            key,
            algorithms=["RS256"],
            audience=settings.GOOGLE_CLIENT_ID,
            issuer=ISSUERS,
            leeway=60,  # our clock and Google's may differ a little
            options={"require": ["exp", "iat", "iss", "aud", "sub"]},
        )
    except jwt.PyJWTError as exc:
        raise InvalidIdToken(f"id_token: {type(exc).__name__}") from exc
    if not isinstance(claims.get("nonce"), str) or not _same(claims["nonce"], nonce):
        raise InvalidIdToken("id_token: another nonce")
    return claims


def _same(a: str, b: str) -> bool:
    return hmac.compare_digest(a.encode(), b.encode())


# Google's signing keys by id, until `expires` (time.monotonic()): kept as
# long as Google's Cache-Control allows, fetched again for a key id not
# among them, but at most once every _REFETCH_AFTER seconds, so made-up key
# ids cannot make the API hammer Google. If Google's keys cannot be had,
# the ones kept serve on for up to _STALE_GRACE after they expired (Google
# lists a key for days after it stops signing with it), and the next try is
# _REFETCH_AFTER later, not at every sign-in. Two sign-ins at once may both
# fetch them: harmless, and no lock to tie to one event loop.
_keys: dict[str, Any] = {}
_keys_expire = 0.0
_keys_fetched = 0.0
_keys_usable_until = 0.0
_REFETCH_AFTER = 60.0
_DEFAULT_KEYS_LIFETIME = 3600.0
_STALE_GRACE = 24 * 3600.0


async def _signing_key(kid: str) -> Any:
    global _keys, _keys_expire, _keys_fetched, _keys_usable_until
    now = time.monotonic()
    stale = now >= _keys_expire
    unknown = kid not in _keys and now - _keys_fetched >= _REFETCH_AFTER
    if stale or unknown:
        try:
            keys, lifetime = await _fetch_keys()
        except GoogleError:
            _keys_fetched = now
            if not _keys or now >= _keys_usable_until:
                raise
            _keys_expire = now + _REFETCH_AFTER
        else:
            _keys, _keys_fetched = keys, time.monotonic()
            _keys_expire = _keys_fetched + lifetime
            _keys_usable_until = _keys_expire + _STALE_GRACE
    key = _keys.get(kid)
    if key is None:
        raise InvalidIdToken("id_token: signed with a key Google does not list")
    return key


async def _fetch_keys() -> tuple[dict[str, Any], float]:
    try:
        async with (
            aiohttp.ClientSession(timeout=_TIMEOUT) as http,
            http.get(CERTS_URL) as response,
        ):
            if response.status != 200:
                raise GoogleError(f"certs request: HTTP {response.status}")
            body = await response.json(content_type=None)
            cache_control = response.headers.get("Cache-Control", "")
    except (aiohttp.ClientError, TimeoutError, ValueError) as exc:
        raise GoogleError(f"certs request: {type(exc).__name__}") from exc
    try:
        keys = {k.key_id: k.key for k in jwt.PyJWKSet.from_dict(body).keys if k.key_id}
    except (jwt.PyJWTError, AttributeError, TypeError) as exc:
        raise GoogleError("certs request: not a key set") from exc
    max_age = re.search(r"max-age=(\d+)", cache_control)
    return keys, float(max_age.group(1)) if max_age else _DEFAULT_KEYS_LIFETIME


def forget_keys() -> None:
    """For tests: the next ID token fetches Google's keys again."""
    global _keys, _keys_expire, _keys_fetched, _keys_usable_until
    _keys, _keys_expire, _keys_fetched, _keys_usable_until = {}, 0.0, 0.0, 0.0


async def revoke(refresh_token: str) -> None:
    """Take back all of TaskFlow's access to the token's account: Google
    cancels every token it gave for the account, not only this one. A token
    that no longer works is as good as revoked."""
    status, answer = await _post(REVOKE_URL, {"token": refresh_token})
    if status != 200 and answer.get("error") != "invalid_token":
        raise GoogleError(f"revoke request: HTTP {status}, {answer.get('error', 'no error code')}")


async def refresh_access_token(refresh_token: str) -> str:
    """A new access token (it lives an hour). Raises AccessRevoked when the
    refresh token is revoked or expired."""
    status, answer = await _post(
        TOKEN_URL,
        {
            "grant_type": "refresh_token",
            "refresh_token": refresh_token,
            "client_id": settings.GOOGLE_CLIENT_ID,
            "client_secret": settings.GOOGLE_CLIENT_SECRET,
        },
    )
    if answer.get("error") == "invalid_grant":
        raise AccessRevoked("token refresh: invalid_grant")
    if status != 200:
        raise GoogleError(f"token refresh: HTTP {status}, {answer.get('error', 'no error code')}")
    return _text(answer, "access_token")


async def put_event(access_token: str, event_id: str, event: dict[str, Any]) -> None:
    """Make the event with this id in the primary calendar what `event` says,
    creating it if it is not there. The id is chosen by TaskFlow, so sending
    the same event again (after an answer that got lost) never makes a second
    one. Raises IdUnusable if the id belongs to an event deleted in Google."""
    url = f"{EVENTS_URL}/{event_id}"
    status, answer = await _request("PUT", url, access_token, event)
    if status in (404, 410):
        status, answer = await _request("POST", EVENTS_URL, access_token, {**event, "id": event_id})
        if status == 409:  # there after all: created meanwhile, or deleted
            status, answer = await _request("PUT", url, access_token, event)
            if status in (404, 410):
                raise IdUnusable(f"event write: HTTP {status}, the id is taken")
    _check(status, answer, "event write")


async def delete_event(access_token: str, event_id: str) -> None:
    """Delete the event from the primary calendar; one that is not there, or
    already deleted, is as good as deleted."""
    status, answer = await _request("DELETE", f"{EVENTS_URL}/{event_id}", access_token)
    if status not in (404, 410):
        _check(status, answer, "event delete")


def _check(status: int, answer: dict[str, Any], what: str) -> None:
    """Raise the error that fits a Calendar API answer that is no success."""
    if 200 <= status < 300:
        return
    reason = _reason(answer)
    message = f"{what}: HTTP {status}, {reason or 'no reason given'}"
    if status == 403 and reason in _NO_PERMISSION:
        raise AccessRevoked(message)
    # 401: the token died after it was refreshed; the next refresh tells
    # whether the access is gone (AccessRevoked) or it was a hiccup.
    if status in (401, 408, 429) or status >= 500 or (status == 403 and reason in _PASSING_403):
        raise GoogleError(message)
    raise Refused(message)


def _reason(answer: dict[str, Any]) -> str | None:
    """The reason of a Calendar API error: errors[0].reason, else status."""
    error = answer.get("error")
    if not isinstance(error, dict):
        return None
    errors = error.get("errors")
    if isinstance(errors, list) and errors and isinstance(errors[0], dict):
        reason = errors[0].get("reason")
        if isinstance(reason, str):
            return reason
    status = error.get("status")
    return status if isinstance(status, str) else None


async def _post(url: str, form: dict[str, Any]) -> tuple[int, dict[str, Any]]:
    """The answer's status and JSON object ({} if it is not one)."""
    return await _send("POST", url, data=form)


async def _request(
    method: str, url: str, access_token: str, body: dict[str, Any] | None = None
) -> tuple[int, dict[str, Any]]:
    return await _send(method, url, json=body, headers={"Authorization": f"Bearer {access_token}"})


async def _send(method: str, url: str, **kwargs: Any) -> tuple[int, dict[str, Any]]:
    try:
        async with (
            aiohttp.ClientSession(timeout=_TIMEOUT) as http,
            http.request(method, url, **kwargs) as response,
        ):
            try:
                answer = await response.json(content_type=None)
            except ValueError:
                answer = None
            return response.status, answer if isinstance(answer, dict) else {}
    except (aiohttp.ClientError, TimeoutError) as exc:
        raise GoogleError(f"no answer: {type(exc).__name__}") from exc


def _text(answer: dict[str, Any], name: str) -> str:
    """The field, if it is there and is text. The error names the field only."""
    value = answer.get(name)
    if not isinstance(value, str) or not value:
        raise GoogleError(f"token request: no {name} in the answer")
    return value


def _claims(id_token: Any) -> dict[str, Any]:
    """Who connected the calendar. Not verified: it came straight from
    Google over TLS, and only names the account. Signing in verifies it in
    full (verify_id_token)."""
    try:
        return jwt.decode(id_token, options={"verify_signature": False})
    except jwt.PyJWTError:
        return {}
