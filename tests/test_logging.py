"""Logs in JSON without secrets (#230): app/core/log_config.py and
app/core/request_context.py."""

import asyncio
import io
import json
import logging
import sys
import threading

import httpx
import pytest
import pytest_asyncio
from fastapi import Depends, FastAPI
from sqlalchemy.ext.asyncio import async_sessionmaker

from app.core.config import Settings, settings
from app.core.database import get_session
from app.core.dependencies import get_current_user
from app.core.log_config import (
    MASK,
    ContextFilter,
    JsonFormatter,
    TextFormatter,
    configure_logging,
    redact,
)
from app.core.request_context import (
    REQUEST_ID_HEADER,
    RequestContextMiddleware,
    request_id_var,
    user_id_var,
)
from app.main import app
from tests.prod_settings import PROD_VALUES

JWT = "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIiwidmVyIjowfQ.c2lnbmF0dXJlLXZhbHVlLWhlcmU"
BOT_TOKEN = "123456789:AAH-abcdefghijklmnopqrstuvwxyz012345"


@pytest.mark.parametrize(
    ("text", "secret"),
    [
        ("Authorization: Bearer abc.def-ghi", "abc.def-ghi"),
        ("header authorization=Basic dXNlcjpwYXNz", "dXNlcjpwYXNz"),
        ("headers {'authorization': 'Basic dXNlcjpw'}", "dXNlcjpw"),
        (f"token {JWT} expired", JWT),
        (f"POST https://api.telegram.org/bot{BOT_TOKEN}/getMe failed", BOT_TOKEN),
        ("GET /callback?code=4/0AbCd&state=xyz123 200", "4/0AbCd"),
        ("GET /callback?code=4/0AbCd&state=xyz123 200", "xyz123"),
        ("POST https://oauth2.googleapis.com/revoke?token=ya29.zzz", "ya29.zzz"),
        ("login password=hunter2 failed", "hunter2"),
        ('body {"email": "a@b.c", "password": "hunter 2"}', "hunter 2"),
        ("{'new_password': 'n3wpass', 'current_password': 'old'}", "n3wpass"),
        ("{'new_password': 'n3wpass', 'current_password': 'old'}", "'old'"),
        ("client_secret: GOCSPX-abc", "GOCSPX-abc"),
        ("api_key=sk-123", "sk-123"),
        ("hash $argon2id$v=19$m=65536,t=3,p=4$c2FsdA$aGFzaA saved", "$argon2id$v=19"),
        (
            "(IntegrityError) duplicate key\n[SQL: INSERT INTO users (email, hashed_password) "
            "VALUES ($1, $2)]\n[parameters: ('a@b.c', 'secret-hash')]\n"
            "(Background on this error at: https://sqlalche.me/e/20/gkpj)",
            "secret-hash",
        ),
        # A name that holds a secret word anywhere (#230 review).
        ("GOOGLE_CLIENT_SECRET=abc123", "abc123"),
        ("CREDENTIALS_ENCRYPTION_KEY=xyz9", "xyz9"),
        ("csrf_token=abc777", "abc777"),
        ("Integration(encrypted_refresh_token='gAAAAxyz')", "gAAAAxyz"),
        ("x-api-key: abc555", "abc555"),
        ("secret = settings.SECRET_KEY", "SECRET_KEY"),
        ("GET /callback?refresh_token=rt1&x=1", "rt1"),
        # Escaped quotes, addresses with a password, parameters mid-line.
        ('{\\"password\\": \\"esc4pe\\"}', "esc4pe"),
        ('{"password": "a\\"b c"}', "b c"),
        ("connect to postgresql+asyncpg://u:dbpw9@db:5432/x failed", "dbpw9"),
        ("redis://:rpw7@host:6379/0", "rpw7"),
        ("x [parameters: ('a', 'secret9')] trailing", "secret9"),
        # An Anthropic key (#33) anywhere, a user's own included.
        ("checking sk-ant-api03-Zx9_y-8w7 for user 4", "sk-ant-api03-Zx9_y-8w7"),
    ],
)
def test_redact_masks_secrets(text, secret):
    masked = redact(text)
    assert secret not in masked
    assert MASK in masked


@pytest.mark.parametrize(
    "text",
    [
        "notification 12 failed",
        "token_version 3 is behind",
        "readiness check redis failed: ConnectionError",
        "GET /api/v1/tasks?status=todo&page=2 HTTP/1.1 200",
        "Telegram update 4815162342 failed",
        "token_version: 3",
        "the token_type=bearer",
        "GET /x?postcode=1 200",
        "Basic validation failed",
    ],
)
def test_redact_leaves_ordinary_text(text):
    assert redact(text) == text


def _record(msg="hello %s", args=("world",), exc_info=None, **extra):
    record = logging.LogRecord("app.test", logging.WARNING, __file__, 1, msg, args, exc_info)
    for key, value in extra.items():
        setattr(record, key, value)
    ContextFilter().filter(record)
    return record


def test_json_line_has_the_fields():
    request_token = request_id_var.set("req-1")
    user_token = user_id_var.set(42)
    try:
        line = JsonFormatter().format(_record())
    finally:
        user_id_var.reset(user_token)
        request_id_var.reset(request_token)

    entry = json.loads(line)
    assert entry["level"] == "WARNING"
    assert entry["logger"] == "app.test"
    assert entry["message"] == "hello world"
    assert entry["request_id"] == "req-1"
    assert entry["user_id"] == 42
    assert entry["time"].endswith("Z")  # UTC
    assert "\n" not in line


def test_json_outside_a_request_has_no_ids():
    entry = json.loads(JsonFormatter().format(_record()))
    assert entry["request_id"] is None
    assert entry["user_id"] is None


def test_json_masks_extra_fields_and_the_exception():
    try:
        raise RuntimeError("connect failed: password=hunter2")
    except RuntimeError:
        import sys

        exc_info = sys.exc_info()
    record = _record(
        "login of %s",
        ("a@b.c",),
        exc_info=exc_info,
        password="hunter2",
        encrypted_refresh_token="gAAAA-refresh",
        headers={"Authorization": f"Bearer {JWT}", "X-Api-Key": "k-123", "Accept": "json"},
        attempt=3,
    )

    line = JsonFormatter().format(record)

    assert "hunter2" not in line
    assert JWT not in line
    entry = json.loads(line)
    assert entry["password"] == MASK
    assert entry["encrypted_refresh_token"] == MASK
    assert entry["headers"] == {"Authorization": MASK, "X-Api-Key": MASK, "Accept": "json"}
    assert entry["attempt"] == 3
    assert "RuntimeError" in entry["exception"]


def test_json_leaves_out_copies_of_the_message():
    record = _record(color_message="\x1b[32mhello\x1b[0m %s", data={"id": "t1", "args": "()"})
    entry = json.loads(JsonFormatter().format(record))
    assert "color_message" not in entry
    assert "data" not in entry


def test_text_line_is_readable_and_masked():
    request_token = request_id_var.set("req-2")
    try:
        line = TextFormatter().format(_record("token=%s", ("abc123",)))
    finally:
        request_id_var.reset(request_token)

    assert "WARNING" in line
    assert "app.test [req=req-2]: token=" in line
    assert "abc123" not in line


@pytest.fixture(autouse=True)
def no_log_settings_from_the_environment(monkeypatch):
    for name in ("LOG_FORMAT", "LOG_LEVEL"):
        monkeypatch.delenv(name, raising=False)


def _settings(**values) -> Settings:
    """Settings from these values alone, not from .env. ENV=prod gets the
    rest of a configuration that prod accepts (#231)."""
    base = PROD_VALUES if values.get("ENV") == "prod" else {"SECRET_KEY": "x" * 16}
    return Settings(_env_file=None, DATABASE_URL=settings.DATABASE_URL, **{**base, **values})


def test_log_format_auto_is_json_only_in_prod():
    assert _settings(ENV="prod").log_json
    assert not _settings(ENV="dev").log_json
    assert _settings(ENV="dev", LOG_FORMAT="JSON").log_json
    assert not _settings(ENV="prod", LOG_FORMAT="text").log_json
    assert _settings(LOG_LEVEL="debug").LOG_LEVEL == "DEBUG"


@pytest.fixture
def restore_logging():
    root = logging.getLogger()
    handlers, level = list(root.handlers), root.level
    names = ("uvicorn", "uvicorn.error", "uvicorn.access", "celery", "aiogram", "anthropic")
    saved = {
        name: (list(logger.handlers), logger.propagate, logger.level)
        for name in names
        for logger in [logging.getLogger(name)]
    }
    hooks = sys.excepthook, threading.excepthook
    yield
    sys.excepthook, threading.excepthook = hooks
    root.handlers[:] = handlers
    root.setLevel(level)
    for name, (h, propagate, logger_level) in saved.items():
        logger = logging.getLogger(name)
        logger.handlers[:] = h
        logger.propagate = propagate
        logger.setLevel(logger_level)


def _ours(root: logging.Logger) -> list[logging.Handler]:
    return [h for h in root.handlers if getattr(h, "_taskflow", False)]


def test_configure_logging_installs_one_handler_and_takes_uvicorn_over(restore_logging):
    access = logging.getLogger("uvicorn.access")
    access.addHandler(logging.StreamHandler())
    access.propagate = False
    access.setLevel(logging.INFO)

    configure_logging(_settings(LOG_FORMAT="json", LOG_LEVEL="WARNING"))
    configure_logging(_settings(LOG_FORMAT="json", LOG_LEVEL="WARNING"))

    root = logging.getLogger()
    ours = _ours(root)
    assert len(ours) == 1
    assert isinstance(ours[0].formatter, JsonFormatter)
    assert root.level == logging.WARNING
    assert access.handlers == []
    assert access.propagate
    assert access.level == logging.NOTSET  # LOG_LEVEL decides, not uvicorn's INFO

    configure_logging(_settings(LOG_FORMAT="text"))
    assert isinstance(_ours(root)[0].formatter, TextFormatter)


async def test_a_debug_log_holds_no_conversation_with_the_assistant(
    restore_logging, anthropic_fake, capsys
):
    # The Anthropic SDK logs whole requests at DEBUG (#422).
    from app.modules.ai.chat import UserMessage
    from app.modules.ai.providers import AnthropicProvider
    from tests.anthropic_fake import GOOD_KEY

    configure_logging(_settings(LOG_FORMAT="text", LOG_LEVEL="DEBUG"))
    logging.getLogger("app.test").debug("debug is on")
    anthropic_fake.replies = [([{"type": "text", "text": "PRIVATE-ANSWER"}], "end_turn")]
    await AnthropicProvider().chat(
        GOOD_KEY,
        system="PRIVATE-SYSTEM",
        messages=[UserMessage("PRIVATE-QUESTION")],
        tools=[],
    )
    logged = capsys.readouterr().err
    assert "debug is on" in logged
    assert "PRIVATE" not in logged
    assert GOOD_KEY not in logged


def test_quiet_loggers_follow_a_higher_level(restore_logging):
    configure_logging(_settings(LOG_FORMAT="text", LOG_LEVEL="ERROR"))
    assert not logging.getLogger("anthropic").isEnabledFor(logging.WARNING)


def test_access_log_switched_off_in_uvicorn_stays_off(restore_logging):
    access = logging.getLogger("uvicorn.access")
    # What uvicorn --no-access-log leaves.
    access.handlers.clear()
    access.propagate = False

    configure_logging(_settings())

    assert not access.propagate


class _Capture:
    """Every record that reaches the root logger, as the JSON lines it
    becomes."""

    def __init__(self) -> None:
        self.stream = io.StringIO()
        self.handler = logging.StreamHandler(self.stream)
        self.handler.setFormatter(JsonFormatter())
        self.handler.addFilter(ContextFilter())

    @property
    def text(self) -> str:
        return self.stream.getvalue()

    def entries(self) -> list[dict]:
        return [json.loads(line) for line in self.text.splitlines() if line]


@pytest.fixture
def captured():
    capture = _Capture()
    root = logging.getLogger()
    level = root.level
    root.addHandler(capture.handler)
    root.setLevel(logging.DEBUG)
    yield capture
    root.removeHandler(capture.handler)
    root.setLevel(level)


async def test_response_carries_a_new_request_id(client):
    r = await client.get("/")
    assert len(r.headers[REQUEST_ID_HEADER]) == 32
    other = await client.get("/")
    assert other.headers[REQUEST_ID_HEADER] != r.headers[REQUEST_ID_HEADER]


async def test_a_clients_request_id_is_kept_when_it_looks_like_one(client):
    r = await client.get("/", headers={REQUEST_ID_HEADER: "proxy-7f3a.1"})
    assert r.headers[REQUEST_ID_HEADER] == "proxy-7f3a.1"


@pytest.mark.parametrize("bad", ["x" * 129, "two words", "a\tb", ""])
async def test_a_clients_odd_request_id_is_replaced(client, bad):
    r = await client.get("/", headers={REQUEST_ID_HEADER: bad})
    assert r.headers[REQUEST_ID_HEADER] != bad
    assert len(r.headers[REQUEST_ID_HEADER]) == 32


async def test_browser_can_read_the_request_id(client):
    origin = settings.cors_origins_list[0]
    r = await client.get("/", headers={"Origin": origin})
    assert REQUEST_ID_HEADER.lower() in r.headers["Access-Control-Expose-Headers"].lower()


@pytest_asyncio.fixture
async def logging_route_client(db_engine):
    """An app whose one route logs for the authenticated user: the user id
    comes from the real get_current_user."""
    probe = FastAPI()

    @probe.get("/probe")
    async def log_something(user=Depends(get_current_user)):
        logging.getLogger("app.probe").info("probe for %s", user.email)
        return {}

    session_factory = async_sessionmaker(db_engine, expire_on_commit=False)

    async def override_get_session():
        async with session_factory() as session:
            yield session

    probe.dependency_overrides[get_session] = override_get_session
    transport = httpx.ASGITransport(app=RequestContextMiddleware(probe))
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as c:
        yield c


async def test_lines_of_a_request_carry_its_ids(user, logging_route_client, captured):
    r = await logging_route_client.get("/probe", headers=user["headers"])
    assert r.status_code == 200

    [entry] = [e for e in captured.entries() if e["logger"] == "app.probe"]
    assert entry["request_id"] == r.headers[REQUEST_ID_HEADER]
    assert entry["user_id"] == user["id"]
    # Nothing is left behind for the next request in this context.
    assert request_id_var.get() is None
    assert user_id_var.get() is None


async def test_login_and_password_change_leave_no_secret_in_the_log(client, captured):
    email, password, new_password = "log@example.com", "first-pass-123", "second-pass-456"
    r = await client.post("/api/v1/auth/register", json={"email": email, "password": password})
    assert r.status_code == 201
    await client.post("/api/v1/auth/login", json={"email": email, "password": "wrong-pass-789"})
    await client.post("/api/v1/auth/login", json={"email": email, "password": "short"})
    login = await client.post("/api/v1/auth/login", json={"email": email, "password": password})
    token = login.json()["access_token"]
    headers = {"Authorization": f"Bearer {token}"}
    await client.post(
        "/api/v1/auth/change-password",
        json={"current_password": "wrong-pass-789", "new_password": new_password},
        headers=headers,
    )
    changed = await client.post(
        "/api/v1/auth/change-password",
        json={"current_password": password, "new_password": new_password},
        headers=headers,
    )
    assert changed.status_code == 200

    for secret in (password, new_password, "wrong-pass-789", token, changed.json()["access_token"]):
        assert secret not in captured.text


@pytest_asyncio.fixture
async def failing_client():
    """The database session raises an error whose text holds secrets."""

    async def broken_session():
        raise RuntimeError(f"cannot connect: password=db-pass-123, header Bearer {JWT}")
        yield  # pragma: no cover  # makes this a generator dependency

    app.dependency_overrides[get_session] = broken_session
    transport = httpx.ASGITransport(app=app, raise_app_exceptions=False)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as c:
        yield c
    app.dependency_overrides.clear()


async def test_an_unhandled_error_is_logged_with_its_request_and_without_secrets(
    failing_client, captured
):
    r = await failing_client.post(
        "/api/v1/auth/login",
        json={"email": "a@example.com", "password": "user-pass-123"},
        headers={"Authorization": f"Bearer {JWT}"},
    )
    assert r.status_code == 500

    assert "db-pass-123" not in captured.text
    assert "user-pass-123" not in captured.text
    assert JWT not in captured.text
    errors = [e for e in captured.entries() if e["logger"] == "app.core.errors"]
    assert errors, captured.text
    assert errors[0]["request_id"] == r.headers[REQUEST_ID_HEADER]
    assert "RuntimeError" in errors[0]["exception"]
    assert MASK in errors[0]["exception"]


def test_worker_lines_carry_the_task_id():
    from app.worker import forget_task_id, log_task_id

    outer = request_id_var.set("request-of-the-caller")
    try:
        log_task_id(task_id="celery-task-1")
        entry = json.loads(JsonFormatter().format(_record()))
        assert entry["request_id"] == "celery-task-1"
        forget_task_id(task_id="celery-task-1")
        # A task run eagerly inside a request gives the request its id back.
        assert request_id_var.get() == "request-of-the-caller"
    finally:
        request_id_var.reset(outer)
    assert request_id_var.get() is None


async def test_ids_outlive_an_unhandled_error_for_the_servers_traceback_line():
    """uvicorn logs "Exception in ASGI application" after the exception has
    left the middleware: that line has to carry the request id too."""

    async def broken(scope, receive, send):
        raise RuntimeError("boom")

    middleware = RequestContextMiddleware(broken)
    scope = {"type": "http", "headers": [(b"x-request-id", b"req-500")]}

    async def serve() -> str | None:  # in a task of its own, as uvicorn does
        try:
            await middleware(scope, None, None)
        except RuntimeError:
            return request_id_var.get()
        return None

    assert await asyncio.create_task(serve()) == "req-500"
    assert request_id_var.get() is None


def test_uncaught_errors_are_logged_masked(restore_logging, captured):
    configure_logging(_settings(LOG_FORMAT="json"))

    try:
        raise ValueError("login failed for password=hunter2")
    except ValueError as error:
        sys.excepthook(type(error), error, error.__traceback__)

    def crash() -> None:
        raise RuntimeError("token=abc123")

    worker = threading.Thread(target=crash)
    worker.start()
    worker.join()

    crashes = [e for e in captured.entries() if e["message"] == "Uncaught exception"]
    assert [e["level"] for e in crashes] == ["CRITICAL", "CRITICAL"]
    assert "hunter2" not in captured.text
    assert "abc123" not in captured.text
