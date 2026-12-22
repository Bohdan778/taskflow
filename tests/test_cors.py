"""CORS headers reach the browser on every response, including a 500 (#13).

Starlette runs the handler for an unhandled exception in ServerErrorMiddleware,
the outermost layer of the app. If CORSMiddleware sits inside it, the 500 goes
out without Access-Control-Allow-Origin, the browser blocks it and the
frontend sees a network error instead of {"error": {"code": "internal_error"}}.
"""

import httpx
import pytest_asyncio

from app.core.config import settings
from app.core.database import get_session
from app.main import app


@pytest_asyncio.fixture
async def failing_client():
    """A client whose database session raises an unhandled exception."""

    async def broken_session():
        raise RuntimeError("boom")
        yield  # pragma: no cover  # makes this a generator dependency

    app.dependency_overrides[get_session] = broken_session
    # ServerErrorMiddleware re-raises after sending the 500: keep it out of the test.
    transport = httpx.ASGITransport(app=app, raise_app_exceptions=False)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as c:
        yield c
    app.dependency_overrides.clear()


async def test_unhandled_error_response_carries_cors_headers(failing_client):
    origin = settings.cors_origins_list[0]
    r = await failing_client.post(
        "/api/v1/auth/login",
        json={"email": "user@example.com", "password": "tram-violet-36"},
        headers={"Origin": origin},
    )

    assert r.status_code == 500
    assert r.json()["error"]["code"] == "internal_error"
    assert r.headers.get("Access-Control-Allow-Origin") == origin
    # Bearer tokens only, no cookies: credentials stay off (#241).
    assert "Access-Control-Allow-Credentials" not in r.headers


async def test_unhandled_error_response_has_no_cors_headers_for_unknown_origin(
    failing_client,
):
    r = await failing_client.post(
        "/api/v1/auth/login",
        json={"email": "user@example.com", "password": "tram-violet-36"},
        headers={"Origin": "http://evil.example"},
    )

    assert r.status_code == 500
    assert "Access-Control-Allow-Origin" not in r.headers


async def test_preflight_from_allowed_origin_is_answered(client):
    origin = settings.cors_origins_list[0]
    r = await client.options(
        "/api/v1/tasks",
        headers={
            "Origin": origin,
            "Access-Control-Request-Method": "PATCH",
            "Access-Control-Request-Headers": "authorization,content-type",
        },
    )

    assert r.status_code == 200
    assert r.headers.get("Access-Control-Allow-Origin") == origin
    assert "PATCH" in r.headers.get("Access-Control-Allow-Methods", "")
