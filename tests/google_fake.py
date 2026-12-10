"""A local stand-in for Google's OAuth server (#38), over real HTTP. It
checks what Google checks: the client, the redirect address, that a code is
used once and that the PKCE verifier fits the challenge it was asked with."""

import base64
import hashlib
import secrets
from dataclasses import dataclass, field
from urllib.parse import parse_qs, urlsplit

import jwt
from aiohttp import web

CLIENT_ID = "test-client.apps.googleusercontent.com"
CLIENT_SECRET = "test-client-secret"
REDIRECT_URI = "http://localhost:5173/settings/google-calendar/callback"


@dataclass
class FakeGoogle:
    account: str = "1001"  # who signs in: Google's stable id of the account
    email: object = "ann@gmail.com"
    # The scopes the user leaves ticked; None: all that were asked for.
    granted: str | None = None
    # Answer every request with this status and a page that is not JSON.
    broken: int | None = None
    # Fields to answer with instead of the right ones.
    odd: dict[str, object] = field(default_factory=dict)
    codes: dict[str, dict[str, str]] = field(default_factory=dict)
    refresh_tokens: dict[str, str] = field(default_factory=dict)  # and whose they are
    revoked: set[str] = field(default_factory=set)

    def consent(self, url: str) -> tuple[str, str]:
        """The user agrees on the page at `url`: the code and the state
        Google sends the browser back with."""
        asked = {k: v[0] for k, v in parse_qs(urlsplit(url).query).items()}
        assert asked["client_id"] == CLIENT_ID
        assert asked["redirect_uri"] == REDIRECT_URI
        assert asked["response_type"] == "code"
        assert asked["code_challenge_method"] == "S256"
        code = f"4/{secrets.token_urlsafe(16)}"
        self.codes[code] = asked
        return code, asked["state"]

    async def token(self, request: web.Request) -> web.Response:
        if self.broken:
            return web.Response(status=self.broken, text="<html>Sorry</html>")
        form = await request.post()
        if (form["client_id"], form["client_secret"]) != (CLIENT_ID, CLIENT_SECRET):
            return web.json_response({"error": "invalid_client"}, status=401)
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
        claims = {"sub": self.account, **({"email": self.email} if self.email else {})}
        answer = {
            "access_token": f"ya29.{secrets.token_urlsafe(8)}",
            "expires_in": 3599,
            "scope": asked["scope"] if self.granted is None else self.granted,
            "token_type": "Bearer",
            "id_token": jwt.encode(claims, "k" * 32),
        }
        # Google gives a refresh token only for offline access, and surely
        # only when the consent page is shown.
        if asked.get("access_type") == "offline" and "consent" in asked.get("prompt", ""):
            answer["refresh_token"] = f"1//{secrets.token_urlsafe(16)}"
            self.refresh_tokens[answer["refresh_token"]] = self.account
        return web.json_response(answer | self.odd)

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

    def app(self) -> web.Application:
        application = web.Application()
        application.add_routes([web.post("/token", self.token), web.post("/revoke", self.revoke)])
        return application
