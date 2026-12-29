from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from typing import TypedDict

from fastapi import APIRouter, FastAPI
from fastapi.middleware.cors import CORSMiddleware
from starlette.types import ASGIApp

from app.core.config import settings
from app.core.errors import register_exception_handlers
from app.core.log_config import configure_logging
from app.core.request_context import REQUEST_ID_HEADER, RequestContextMiddleware
from app.core.security import make_hash_of_nobody
from app.modules.ai import cloudflare
from app.modules.ai.router import router as ai_router
from app.modules.ai.router import usage_router as ai_usage_router
from app.modules.analytics.router import router as analytics_router
from app.modules.auth.router import router as auth_router
from app.modules.canvases.router import router as canvases_router
from app.modules.dashboard.router import router as dashboard_router
from app.modules.google_login.router import router as google_login_router
from app.modules.habits.router import router as habits_router
from app.modules.health import logging as health_logging
from app.modules.health.router import router as health_router
from app.modules.integrations.router import router as integrations_router
from app.modules.mfa.router import router as mfa_router
from app.modules.passkeys.router import router as passkeys_router
from app.modules.projects.router import router as projects_router
from app.modules.schedule.router import router as schedule_router
from app.modules.tasks.router import router as tasks_router
from app.modules.telegram.router import router as telegram_router
from app.modules.users.router import router as users_router

# Before uvicorn logs a request: it set up its own loggers before importing
# the app, and these replace them (#230).
configure_logging()


class TaskFlowAPI(FastAPI):
    def build_middleware_stack(self) -> ASGIApp:
        # CORS wraps the whole stack, ServerErrorMiddleware included. Added with
        # add_middleware it would sit inside ServerErrorMiddleware, so the 500
        # for an unhandled exception would leave without CORS headers and the
        # browser would block it.
        # The request id (#230) is outermost of all: the 500's log line and
        # uvicorn's access line carry it too.
        return RequestContextMiddleware(
            CORSMiddleware(
                super().build_middleware_stack(),
                allow_origins=settings.cors_origins_list,
                # The API takes a Bearer header, never a cookie (#241): a
                # cookie added later must not become readable cross-origin.
                allow_credentials=False,
                allow_methods=["*"],
                allow_headers=["*"],
                # X-Total-Count: list pagination total, read by the frontend.
                expose_headers=["X-Total-Count", REQUEST_ID_HEADER],
            )
        )


@asynccontextmanager
async def lifespan(_app: FastAPI) -> AsyncIterator[None]:
    # Before the first request, so an unknown email at login takes no longer
    # than a wrong password from the start (#254).
    await make_hash_of_nobody()
    cloudflare.warn_if_priced_as_default()
    yield


class DocsUrls(TypedDict):
    docs_url: str | None
    redoc_url: str | None
    openapi_url: str | None


def docs_urls(env: str) -> DocsUrls:
    """Swagger UI, ReDoc and the schema only outside prod (#241): Caddy does
    not route them anyway, this keeps them off port 8000 on the server too.
    scripts/export_openapi.py builds the schema with app.openapi(), which
    does not depend on them."""
    on = env != "prod"
    return {
        "docs_url": "/docs" if on else None,
        "redoc_url": "/redoc" if on else None,
        "openapi_url": "/openapi.json" if on else None,
    }


app = TaskFlowAPI(title="TaskFlow", version="1.0.0", lifespan=lifespan, **docs_urls(settings.ENV))
register_exception_handlers(app)

api_v1 = APIRouter(prefix="/api/v1")
for _router in (
    auth_router,
    google_login_router,
    passkeys_router,
    mfa_router,
    users_router,
    habits_router,
    tasks_router,
    projects_router,
    schedule_router,
    analytics_router,
    dashboard_router,
    telegram_router,
    integrations_router,
    canvases_router,
    ai_router,
    ai_usage_router,
):
    api_v1.include_router(_router)
app.include_router(api_v1)
app.include_router(health_router)
health_logging.install()


@app.get("/")
async def root():
    return {"message": "TaskFlow is alive"}
