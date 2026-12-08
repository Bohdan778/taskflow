"""Unified error response format.

Every error body looks like:
    {"error": {"code": "<machine_code>", "message": "<text>", "details": null | [...]}}
"""

import logging
from typing import Any

from fastapi import FastAPI, HTTPException, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse
from starlette.exceptions import HTTPException as StarletteHTTPException

logger = logging.getLogger(__name__)

_CODES = {
    400: "bad_request",
    401: "unauthorized",
    403: "forbidden",
    404: "not_found",
    405: "method_not_allowed",
    409: "conflict",
    422: "validation_error",
    429: "too_many_requests",
    500: "internal_error",
    502: "bad_gateway",
    503: "service_unavailable",
    504: "gateway_timeout",
}


def error_body(code: str, message: str, details: Any = None) -> dict[str, Any]:
    return {"error": {"code": code, "message": message, "details": details}}


class ApiError(HTTPException):
    """An HTTP error whose body carries details (JSON-ready), e.g. the
    records a 409 conflicts with, or a code of its own where clients must
    tell two errors of one status apart (else the status's code)."""

    def __init__(
        self, status_code: int, message: str, details: Any = None, *, code: str | None = None
    ):
        super().__init__(status_code=status_code, detail=message)
        self.details = details
        self.code = code


async def http_exception_handler(request: Request, exc: StarletteHTTPException):
    # Only ours: another class's `code` may not be a string (#177).
    own = exc.code if isinstance(exc, ApiError) else None
    code = own or _CODES.get(
        exc.status_code, "internal_error" if exc.status_code >= 500 else "error"
    )
    message = exc.detail if isinstance(exc.detail, str) else str(exc.detail)
    return JSONResponse(
        error_body(code, message, getattr(exc, "details", None)),
        status_code=exc.status_code,
        headers=getattr(exc, "headers", None),
    )


async def validation_exception_handler(request: Request, exc: RequestValidationError):
    details = [
        {"loc": [str(p) for p in e["loc"]], "msg": e["msg"], "type": e["type"]}
        for e in exc.errors()
    ]
    return JSONResponse(
        error_body("validation_error", "Request validation failed", details),
        status_code=422,
    )


async def unhandled_exception_handler(request: Request, exc: Exception):
    logger.exception("Unhandled error on %s %s", request.method, request.url.path)
    return JSONResponse(error_body("internal_error", "Internal server error"), status_code=500)


def register_exception_handlers(app: FastAPI) -> None:
    app.add_exception_handler(StarletteHTTPException, http_exception_handler)  # type: ignore[arg-type]
    app.add_exception_handler(RequestValidationError, validation_exception_handler)  # type: ignore[arg-type]
    app.add_exception_handler(Exception, unhandled_exception_handler)
