"""A local stand-in for Google's OAuth server (#38), the events of each
account's primary calendar (#39) and its keys for ID tokens (#209), over
real HTTP. It checks what Google checks: the client, the redirect address,
that a code is used once, that the PKCE verifier fits the challenge it was
asked with, and that a calendar request carries a live access token of the
account. Its ID tokens are signed with RS256, as Google's, with the key it
lists at /certs, and carry the nonce the sign-in asked with."""

import base64
import hashlib
import secrets
import time
from collections.abc import Awaitable, Callable
from dataclasses import dataclass, field
from typing import Any
from urllib.parse import parse_qs, urlsplit

import jwt
from aiohttp import web
from cryptography.fernet import Fernet
from cryptography.hazmat.primitives.asymmetric import rsa

CLIENT_ID = "test-client.apps.googleusercontent.com"
CLIENT_SECRET = "test-client-secret"
REDIRECT_URI = "http://localhost:5173/settings/google-calendar/callback"
LOGIN_REDIRECT_URI = "http://localhost:5173/login/google/callback"
KEY = Fernet.generate_key().decode()  # CREDENTIALS_ENCRYPTION_KEY
# The key the fake signs ID tokens with, and another nobody lists.
SIGNING_KEY = rsa.generate_private_key(public_exponent=65537, key_size=2048)
SIGNING_KID = "fake-key-1"
OTHER_KEY = rsa.generate_private_key(public_exponent=65537, key_size=2048)
ISSUER = "https://accounts.google.com"


@dataclass
class FakeGoogle:
    account: str = "1001"  # who signs in: Google's stable id of the account
    email: object = "ann@gmail.com"
    # The scopes the user leaves ticked; None: all that were asked for.
    granted: str | None = None
    # Answer every request with this status and a page that is not JSON.
    broken: int | None = None
    # Whether Google says the account owns the address (#209), and the
    # Google Workspace domain of the account, if any.
    email_verified: bool = True
    hosted_domain: str | None = None
    # Fields to answer with instead of the right ones.
    odd: dict[str, object] = field(default_factory=dict)
    # Claims of the ID token to put instead of the right ones (#209).
    odd_claims: dict[str, object] = field(default_factory=dict)
    # Sign the ID token with OTHER_KEY under SIGNING_KID (a forgery).
    forge: bool = False
    # How many times /certs was asked for, and its answer's status while it
    # is down.
    certs_served: int = 0
    certs_broken: int | None = None
    codes: dict[str, dict[str, str]] = field(default_factory=dict)
    refresh_tokens: dict[str, str] = field(default_factory=dict)  # and whose they are
    revoked: set[str] = field(default_factory=set)
    access_tokens: dict[str, str] = field(default_factory=dict)  # and whose they are
    # Each account's primary calendar: event id -> the event as last written.
    # A deleted event stays, with status "cancelled", as at Google.
    calendars: dict[str, dict[str, dict[str, Any]]] = field(default_factory=dict)
    # Answers for the next calendar requests, in order: (status, reason).
    failures: list[tuple[int, str]] = field(default_factory=list)
    # Every calendar request: (method, event id or None).
    calls: list[tuple[str, str | None]] = field(default_factory=list)
    # Run at the start of every calendar request, before it is answered.
    during_request: Callable[[], Awaitable[None]] | None = None

    def consent(self, url: str) -> tuple[str, str]:
        """The user agrees on the page at `url`: the code and the state
        Google sends the browser back with."""
        asked = {k: v[0] for k, v in parse_qs(urlsplit(url).query).items()}
        assert asked["client_id"] == CLIENT_ID
        assert asked["redirect_uri"] in (REDIRECT_URI, LOGIN_REDIRECT_URI)
        assert asked["response_type"] == "code"
        assert asked["code_challenge_method"] == "S256"
        code = f"4/{secrets.token_urlsafe(16)}"
        self.codes[code] = asked
        return code, asked["state"]

    def events(self, account: str | None = None) -> dict[str, dict[str, Any]]:
        """The events of the account's calendar that are not deleted."""
        calendar = self.calendars.get(account or self.account, {})
        return {i: e for i, e in calendar.items() if e.get("status") != "cancelled"}

    async def token(self, request: web.Request) -> web.Response:
        if self.broken:
            return web.Response(status=self.broken, text="<html>Sorry</html>")
        form = await request.post()
        if (form["client_id"], form["client_secret"]) != (CLIENT_ID, CLIENT_SECRET):
            return web.json_response({"error": "invalid_client"}, status=401)
        if form["grant_type"] == "refresh_token":
            return self._refresh(str(form["refresh_token"]))
        asked = self.codes.pop(str(form["code"]), None)
        digest = hashlib.sha256(str(form["code_verifier"]).encode()).digest()
        challenge = base64.urlsafe_b64encode(digest).rstrip(b"=").decode()
        if (
            asked is None
            or form["grant_type"] != "authorization_code"
            or form["redirect_uri"] != asked["redirect_uri"]
            or challenge != asked["code_challenge"]
        ):
            return web.json_response({"error": "invalid_grant"}, status=400)
        now = int(time.time())
        claims: dict[str, object] = {
            "iss": ISSUER,
            "aud": CLIENT_ID,
            "sub": self.account,
            "iat": now,
            "exp": now + 3600,
            **({"email": self.email, "email_verified": self.email_verified} if self.email else {}),
            **({"nonce": asked["nonce"]} if "nonce" in asked else {}),
            **({"hd": self.hosted_domain} if self.hosted_domain else {}),
        }
        claims = {k: v for k, v in (claims | self.odd_claims).items() if v is not None}
        key = OTHER_KEY if self.forge else SIGNING_KEY
        answer = {
            "access_token": f"ya29.{secrets.token_urlsafe(8)}",
            "expires_in": 3599,
            "scope": asked["scope"] if self.granted is None else self.granted,
            "token_type": "Bearer",
            "id_token": jwt.encode(claims, key, algorithm="RS256", headers={"kid": SIGNING_KID}),
        }
        # Google gives a refresh token only for offline access, and surely
        # only when the consent page is shown.
        if asked.get("access_type") == "offline" and "consent" in asked.get("prompt", ""):
            answer["refresh_token"] = f"1//{secrets.token_urlsafe(16)}"
            self.refresh_tokens[answer["refresh_token"]] = self.account
        return web.json_response(answer | self.odd)

    async def certs(self, request: web.Request) -> web.Response:
        self.certs_served += 1
        if self.certs_broken:
            return web.Response(status=self.certs_broken, text="<html>Sorry</html>")
        public = jwt.algorithms.RSAAlgorithm.to_jwk(SIGNING_KEY.public_key(), as_dict=True)
        key = {**public, "kid": SIGNING_KID, "alg": "RS256", "use": "sig"}
        return web.json_response({"keys": [key]}, headers={"Cache-Control": "public, max-age=3600"})

    async def revoke(self, request: web.Request) -> web.Response:
        if self.broken:
            return web.Response(status=self.broken, text="<html>Sorry</html>")
        token = str((await request.post())["token"])
        if token in self.revoked or token not in self.refresh_tokens:
            return web.json_response({"error": "invalid_token"}, status=400)
        # Not just this token: revoking takes the whole project's access to
        # the account back, whichever of its tokens is sent.
        account = self.refresh_tokens[token]
        self.revoked |= {t for t, whose in self.refresh_tokens.items() if whose == account}
        return web.json_response({})

    def _refresh(self, refresh_token: str) -> web.Response:
        if refresh_token in self.revoked or refresh_token not in self.refresh_tokens:
            return web.json_response({"error": "invalid_grant"}, status=400)
        access_token = f"ya29.{secrets.token_urlsafe(8)}"
        self.access_tokens[access_token] = self.refresh_tokens[refresh_token]
        return web.json_response(
            {"access_token": access_token, "expires_in": 3599, "token_type": "Bearer"}
        )

    # --- the Calendar API: events of the primary calendar ------------------

    async def _calendar(self, request: web.Request) -> tuple[dict | None, web.Response | None]:
        """The calendar the request's token opens, or the answer to give."""
        event_id = request.match_info.get("event_id")
        self.calls.append((request.method, event_id))
        if self.during_request is not None:
            await self.during_request()
        if self.failures:
            status, reason = self.failures.pop(0)
            return None, _error(status, reason)
        token = request.headers.get("Authorization", "").removeprefix("Bearer ")
        account = self.access_tokens.get(token)
        alive = {t for t, whose in self.refresh_tokens.items() if whose == account} - self.revoked
        if account is None or not alive:
            return None, _error(401, "authError")
        return self.calendars.setdefault(account, {}), None

    async def insert_event(self, request: web.Request) -> web.Response:
        calendar, refused = await self._calendar(request)
        if calendar is None:
            return refused  # type: ignore[return-value]
        event = await request.json()
        if event.get("id") in calendar:  # deleted ones too: an id is never reused
            return _error(409, "duplicate")
        calendar[event["id"]] = event
        return web.json_response(event)

    async def update_event(self, request: web.Request) -> web.Response:
        calendar, refused = await self._calendar(request)
        if calendar is None:
            return refused  # type: ignore[return-value]
        event_id = request.match_info["event_id"]
        if event_id not in calendar:
            return _error(404, "notFound")
        if calendar[event_id].get("status") == "cancelled":
            return _error(410, "deleted")
        calendar[event_id] = {**await request.json(), "id": event_id}
        return web.json_response(calendar[event_id])

    async def delete_event(self, request: web.Request) -> web.Response:
        calendar, refused = await self._calendar(request)
        if calendar is None:
            return refused  # type: ignore[return-value]
        event_id = request.match_info["event_id"]
        if event_id not in calendar:
            return _error(404, "notFound")
        if calendar[event_id].get("status") == "cancelled":
            return _error(410, "deleted")
        calendar[event_id]["status"] = "cancelled"
        return web.Response(status=204)

    def app(self) -> web.Application:
        application = web.Application()
        application.add_routes(
            [
                web.post("/token", self.token),
                web.post("/revoke", self.revoke),
                web.get("/certs", self.certs),
                web.post("/calendar/events", self.insert_event),
                web.put("/calendar/events/{event_id}", self.update_event),
                web.delete("/calendar/events/{event_id}", self.delete_event),
            ]
        )
        return application


def _error(status: int, reason: str) -> web.Response:
    """An error as the Calendar API words it."""
    body = {"error": {"code": status, "message": reason, "errors": [{"reason": reason}]}}
    return web.json_response(body, status=status)
