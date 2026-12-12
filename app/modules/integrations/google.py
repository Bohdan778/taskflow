"""Google's OAuth 2.0 server (#38) and the events of the user's primary
calendar (#39): the adapter that knows their addresses, parameters and
answers. Tokens, codes and the client secret are never logged: of a refusal,
only Google's error code is.

Errors: GoogleError is one that may pass (no answer, 5xx, a rate limit), so
the request is worth sending again later. Its subclasses are not."""

import base64
import hashlib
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


def authorization_url(state: str, verifier: str) -> str:
    """Google's page where the user picks an account and agrees. `verifier`
    is the PKCE secret exchange_code must bring to use the code."""
    digest = hashlib.sha256(verifier.encode()).digest()
    query = {
        "client_id": settings.GOOGLE_CLIENT_ID,
        "redirect_uri": settings.GOOGLE_REDIRECT_URI,
        "response_type": "code",
        "scope": f"openid email {EVENTS_SCOPE}",
        "state": state,
        "code_challenge": base64.urlsafe_b64encode(digest).rstrip(b"=").decode(),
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
    """Who signed in. Not verified: it came straight from Google over TLS."""
    try:
        return jwt.decode(id_token, options={"verify_signature": False})
    except jwt.PyJWTError:
        return {}
