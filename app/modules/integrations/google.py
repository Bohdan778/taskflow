"""Google's OAuth 2.0 server (#38): the adapter that knows its addresses,
parameters and answers. Tokens, codes and the client secret are never
logged: of a refusal, only Google's error code is."""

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
# Events on the calendars the user owns: the narrowest scope that can write to
# their main calendar. Not the calendars others share with them.
EVENTS_SCOPE = "https://www.googleapis.com/auth/calendar.events.owned"
_TIMEOUT = aiohttp.ClientTimeout(total=10)


class GoogleError(Exception):
    """Google did not answer, or answered something unexpected."""


class CodeRefused(GoogleError):
    """The authorization code is wrong, used or expired."""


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


async def _post(url: str, form: dict[str, Any]) -> tuple[int, dict[str, Any]]:
    """The answer's status and JSON object ({} if it is not one)."""
    try:
        async with (
            aiohttp.ClientSession(timeout=_TIMEOUT) as http,
            http.post(url, data=form) as response,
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
