"""Who and which request a log line belongs to (#230).

RequestContextMiddleware gives every HTTP request an id: the client's
X-Request-ID when it looks like one (a proxy in front can set it), else a
new one. The id goes back in the response's X-Request-ID, so a user's report
can be matched to the server's lines. get_current_user sets the user id. The
worker sets the request id to the Celery task's id. app/core/log_config.py
puts both on every record.
"""

import re
import uuid
from contextvars import ContextVar

from starlette.datastructures import MutableHeaders
from starlette.types import ASGIApp, Message, Receive, Scope, Send

request_id_var: ContextVar[str | None] = ContextVar("request_id", default=None)
user_id_var: ContextVar[int | None] = ContextVar("user_id", default=None)

REQUEST_ID_HEADER = "X-Request-ID"
# What a client's id may look like: anything else (too long, spaces, control
# characters that would break a log line) is replaced with a new id.
_VALID_ID = re.compile(r"[A-Za-z0-9._:-]{1,128}")


def new_request_id() -> str:
    return uuid.uuid4().hex


def request_id_from(value: str | None) -> str:
    if value is not None and _VALID_ID.fullmatch(value):
        return value
    return new_request_id()


class RequestContextMiddleware:
    """Pure ASGI, so the id is set in the same context the app and uvicorn's
    access log run in."""

    def __init__(self, app: ASGIApp) -> None:
        self.app = app

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http":
            await self.app(scope, receive, send)
            return
        header = None
        for name, value in scope["headers"]:
            if name == b"x-request-id":
                header = value.decode("latin-1")
                break
        request_id = request_id_from(header)

        async def send_with_id(message: Message) -> None:
            if message["type"] == "http.response.start":
                MutableHeaders(scope=message)[REQUEST_ID_HEADER] = request_id
            await send(message)

        request_token = request_id_var.set(request_id)
        user_token = user_id_var.set(None)
        # Reset only when the app returns: after an unhandled error uvicorn
        # logs the traceback ("Exception in ASGI application") once the
        # exception has left here, and that line keeps the ids. Nothing
        # leaks: uvicorn runs each request in a task of its own.
        await self.app(scope, receive, send_with_id)
        user_id_var.reset(user_token)
        request_id_var.reset(request_token)
