"""API versioning, /users/me and the unified error format (issue #4)."""

import json

import pytest
from starlette.exceptions import HTTPException as StarletteHTTPException

from app.core.errors import ApiError, http_exception_handler


@pytest.mark.parametrize(
    "path", ["/auth/login", "/tasks", "/habits", "/schedule", "/analytics/overview"]
)
async def test_unversioned_paths_are_gone(client, path):
    r = await client.get(path)
    assert r.status_code == 404


@pytest.mark.parametrize(
    "path", ["/api/v1/tasks", "/api/v1/habits", "/api/v1/schedule", "/api/v1/analytics/overview"]
)
async def test_all_routers_mounted_under_api_v1(client, auth_headers, path):
    r = await client.get(path, headers=auth_headers)
    assert r.status_code == 200, r.text


async def test_users_me_returns_current_user(client, user):
    r = await client.get("/api/v1/users/me", headers=user["headers"])
    assert r.status_code == 200
    body = r.json()
    assert body["id"] == user["id"]
    assert body["email"] == user["email"]
    assert "password_hash" not in body and "password" not in body


async def test_users_me_requires_auth(client):
    r = await client.get("/api/v1/users/me")
    assert r.status_code == 401
    assert r.json()["error"]["code"] == "unauthorized"


async def test_http_error_uses_unified_format(client, user):
    r = await client.post(
        "/api/v1/auth/register", json={"email": user["email"], "password": "tram-violet-36"}
    )
    assert r.status_code == 409
    assert r.json() == {
        "error": {"code": "conflict", "message": "Email already registered", "details": None}
    }


async def test_validation_error_uses_unified_format(client):
    r = await client.post("/api/v1/auth/register", json={"email": "bad", "password": "short"})
    assert r.status_code == 422
    error = r.json()["error"]
    assert error["code"] == "validation_error"
    assert error["message"]
    assert isinstance(error["details"], list) and error["details"]
    assert {"loc", "msg"} <= set(error["details"][0])


async def test_only_api_error_gives_a_code_of_its_own():
    """Another HTTP error with a `code` attribute (an int, as in Starlette's
    WebSocketException) keeps the status's code: the client expects a string
    (#177)."""

    class Coded(StarletteHTTPException):
        code = 1008

    r = await http_exception_handler(None, Coded(404, "Gone"))  # type: ignore[arg-type]

    assert json.loads(r.body)["error"]["code"] == "not_found"


def test_api_error_takes_its_code_by_name_only():
    """Given by position, a code would land in details unnoticed (#177)."""
    with pytest.raises(TypeError):
        ApiError(404, "Gone", None, "gone")  # type: ignore[misc]


async def test_unknown_route_uses_unified_format(client):
    r = await client.get("/api/v1/nope")
    assert r.status_code == 404
    assert r.json()["error"]["code"] == "not_found"


async def test_unhandled_exception_returns_500_without_leaking(db_engine):
    import httpx

    from app.main import app

    @app.get("/api/v1/_boom")
    async def boom():
        raise RuntimeError("secret internal detail")

    try:
        transport = httpx.ASGITransport(app=app, raise_app_exceptions=False)
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as c:
            r = await c.get("/api/v1/_boom")
    finally:
        app.router.routes[:] = [
            x for x in app.router.routes if getattr(x, "path", "") != "/api/v1/_boom"
        ]
    assert r.status_code == 500
    assert r.json()["error"]["code"] == "internal_error"
    assert "secret" not in r.text


async def test_openapi_declares_bearer_auth_and_v1_paths(client):
    r = await client.get("/openapi.json")
    assert r.status_code == 200
    spec = r.json()
    assert "/api/v1/users/me" in spec["paths"]
    assert "/api/v1/auth/login" in spec["paths"]
    # Health probes stay at the root, outside the API version (#229).
    unversioned = {"/", "/health", "/health/ready"}
    assert all(p.startswith("/api/v1") or p in unversioned for p in spec["paths"])
    schemes = spec["components"]["securitySchemes"]
    assert any(s.get("scheme") == "bearer" for s in schemes.values())


async def test_5xx_http_exceptions_get_specific_codes(db_engine):
    import httpx
    from fastapi import HTTPException

    from app.main import app

    @app.get("/api/v1/_unavailable")
    async def unavailable():
        raise HTTPException(status_code=503, detail="down")

    try:
        transport = httpx.ASGITransport(app=app)
        async with httpx.AsyncClient(transport=transport, base_url="http://test") as c:
            r = await c.get("/api/v1/_unavailable")
    finally:
        app.router.routes[:] = [
            x for x in app.router.routes if getattr(x, "path", "") != "/api/v1/_unavailable"
        ]
    assert r.status_code == 503
    assert r.json()["error"]["code"] == "service_unavailable"


async def test_no_api_docs_in_prod():
    """/docs, /redoc and /openapi.json are not served with ENV=prod (#241);
    the schema itself is still built (scripts/export_openapi.py)."""
    import httpx
    from fastapi import FastAPI

    from app.main import docs_urls

    prod = FastAPI(**docs_urls("prod"))
    transport = httpx.ASGITransport(app=prod)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as c:
        for path in ("/docs", "/redoc", "/openapi.json"):
            assert (await c.get(path)).status_code == 404, path
    assert prod.openapi()["openapi"]
    assert docs_urls("dev") == {
        "docs_url": "/docs",
        "redoc_url": "/redoc",
        "openapi_url": "/openapi.json",
    }
