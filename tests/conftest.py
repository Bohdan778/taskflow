"""Test infrastructure: separate PostgreSQL database, migrations, per-test cleanup.

The test database is TEST_DATABASE_URL, or the DATABASE_URL from .env with
"_test" appended to the database name. It is created automatically and
migrated with Alembic once per test session. Tables are emptied before every
test, so tests never share data and the dev database is never touched.
"""

import asyncio
import os
import subprocess
import sys
from pathlib import Path
from urllib.parse import urlsplit, urlunsplit

import asyncpg
import httpx
import pytest
import pytest_asyncio
from dotenv import dotenv_values

ROOT = Path(__file__).resolve().parent.parent


def _resolve_test_url() -> str:
    explicit = os.environ.get("TEST_DATABASE_URL")
    if explicit:
        return explicit
    base = os.environ.get("DATABASE_URL") or dotenv_values(ROOT / ".env").get("DATABASE_URL")
    if not base:
        pytest.exit(
            "Set TEST_DATABASE_URL (or DATABASE_URL in .env) to run tests.",
            returncode=2,
        )
    parts = urlsplit(base)
    return urlunsplit(parts._replace(path=parts.path + "_test"))


TEST_DATABASE_URL = _resolve_test_url()
_db_name = urlsplit(TEST_DATABASE_URL).path.lstrip("/")
if not _db_name.endswith("_test"):
    pytest.exit(
        f"Refusing to run: test database name must end with '_test', got '{_db_name}'.",
        returncode=2,
    )

# Must be set before `app` is imported: real environment variables take
# priority over .env in pydantic-settings.
os.environ["DATABASE_URL"] = TEST_DATABASE_URL
os.environ["ENV"] = "test"
os.environ["CORS_ORIGINS"] = "http://localhost:5173"  # don't depend on local .env
os.environ.setdefault("SECRET_KEY", "test-secret-key-not-for-production")

from sqlalchemy.ext.asyncio import async_sessionmaker  # noqa: E402

from app.core.database import Base, get_session, make_engine  # noqa: E402
from app.main import app  # noqa: E402


async def _create_database_if_missing() -> None:
    parts = urlsplit(TEST_DATABASE_URL.replace("+asyncpg", ""))
    admin_url = urlunsplit(parts._replace(path="/postgres"))
    conn = await asyncpg.connect(admin_url)
    try:
        exists = await conn.fetchval("SELECT 1 FROM pg_database WHERE datname = $1", _db_name)
        if not exists:
            await conn.execute(f'CREATE DATABASE "{_db_name}"')
    finally:
        await conn.close()


async def _reset_ids() -> None:
    """Empty the tables and restart their id sequences, once per session.

    db_engine empties the tables before every test with DELETE, which keeps
    the sequences going; tests use 999999 as an id that does not exist, and
    a local test database kept across runs would reach it (#115)."""
    tables = ", ".join(f'"{t.name}"' for t in Base.metadata.sorted_tables)
    conn = await asyncpg.connect(TEST_DATABASE_URL.replace("+asyncpg", ""))
    try:
        await conn.execute(f"TRUNCATE {tables} RESTART IDENTITY CASCADE")
    finally:
        await conn.close()


@pytest.fixture(scope="session", autouse=True)
def migrated_database():
    """Create the test database (if needed), apply all migrations and restart
    the id sequences."""
    asyncio.run(_create_database_if_missing())
    subprocess.run(
        [sys.executable, "-m", "alembic", "upgrade", "head"],
        cwd=ROOT,
        check=True,
        env=os.environ.copy(),
    )
    asyncio.run(_reset_ids())


@pytest.fixture(autouse=True)
def no_real_telegram(monkeypatch):
    """Tests never reach the real Bot API, whatever .env says: the worker
    sends reminders through the bot when one is configured (#32). A test
    that needs the bot configured sets these itself."""
    from app.core.config import settings

    monkeypatch.setattr(settings, "TELEGRAM_BOT_TOKEN", None)
    monkeypatch.setattr(settings, "TELEGRAM_BOT_USERNAME", None)


@pytest.fixture(autouse=True)
def no_real_mail(monkeypatch):
    """Tests never reach a real mail server, whatever .env says: without
    SMTP_HOST no email is queued (#208). Tests of emails use mail_server
    (tests/smtp_fake.py)."""
    from app.core.config import settings

    monkeypatch.setattr(settings, "SMTP_HOST", None)


@pytest.fixture(autouse=True)
def no_real_google(monkeypatch):
    """Tests never reach the real Google, whatever .env says. A test that
    needs it configured uses google_configured (tests/google_fake.py)."""
    from app.core.config import settings

    for name in ("GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET", "CREDENTIALS_ENCRYPTION_KEY"):
        monkeypatch.setattr(settings, name, None)


@pytest.fixture(autouse=True)
def no_real_anthropic(monkeypatch):
    """Tests never reach Anthropic's API (#33, #422): a request there goes to an
    address nobody answers at. A test that needs answers uses anthropic_fake."""
    from app.modules.ai import providers

    monkeypatch.setattr(providers, "ANTHROPIC_BASE_URL", "http://127.0.0.1:9")


@pytest.fixture(autouse=True)
def no_real_cloudflare(monkeypatch):
    """Tests never reach Cloudflare (#422), whatever .env says: the server has
    no AI account of its own, and a request would go to an address nobody
    answers at. A test that needs answers uses cloudflare_fake."""
    from app.core.config import settings
    from app.modules.ai import cloudflare

    monkeypatch.setattr(settings, "CLOUDFLARE_ACCOUNT_ID", None)
    monkeypatch.setattr(settings, "CLOUDFLARE_AI_TOKEN", None)
    monkeypatch.setattr(cloudflare, "CLOUDFLARE_BASE_URL", "http://127.0.0.1:9")


@pytest_asyncio.fixture
async def cloudflare_fake(monkeypatch):
    """The server has a Cloudflare account, answered by tests/cloudflare_fake.py."""
    from aiohttp.test_utils import TestServer

    from app.core.config import settings
    from app.modules.ai import cloudflare
    from tests.cloudflare_fake import ACCOUNT_ID, TOKEN, FakeCloudflare

    monkeypatch.setattr(settings, "CLOUDFLARE_ACCOUNT_ID", ACCOUNT_ID)
    monkeypatch.setattr(settings, "CLOUDFLARE_AI_TOKEN", TOKEN)
    fake = FakeCloudflare()
    async with TestServer(fake.app()) as server:
        url = str(server.make_url("")).rstrip("/")
        monkeypatch.setattr(cloudflare, "CLOUDFLARE_BASE_URL", url)
        yield fake


@pytest_asyncio.fixture
async def anthropic_fake(monkeypatch):
    """Keys can be saved (CREDENTIALS_ENCRYPTION_KEY set), and Anthropic is
    answered by tests/anthropic_fake.py."""
    from aiohttp.test_utils import TestServer

    from app.core.config import settings
    from app.modules.ai import providers
    from tests.anthropic_fake import FakeAnthropic
    from tests.google_fake import KEY

    monkeypatch.setattr(settings, "CREDENTIALS_ENCRYPTION_KEY", KEY)
    fake = FakeAnthropic()
    async with TestServer(fake.app()) as server:
        monkeypatch.setattr(providers, "ANTHROPIC_BASE_URL", str(server.make_url("")).rstrip("/"))
        yield fake


@pytest.fixture(autouse=True)
def rate_limit_redis(monkeypatch):
    """Rate limits (#236) count in an empty fake Redis of each test's own,
    never a real one, and are off: a test that registers or logs in many
    times is not a test of limits. tests/test_rate_limit.py turns them on.
    The fixture's value is a client of that fake Redis, to look inside."""
    import fakeredis

    from app.core import rate_limit
    from app.core.config import settings

    server = fakeredis.FakeServer()
    monkeypatch.setattr(rate_limit, "redis_client", lambda: fakeredis.FakeAsyncRedis(server=server))
    monkeypatch.setattr(settings, "RATE_LIMIT_ENABLED", False)
    return fakeredis.FakeAsyncRedis(server=server)


@pytest.fixture(autouse=True)
def no_pwned_passwords(monkeypatch):
    """New passwords are not looked up in Pwned Passwords (#207): tests never
    reach the internet. tests/test_password_rules.py turns it on against a
    local stand-in."""
    from app.core.config import settings

    monkeypatch.setattr(settings, "PWNED_PASSWORDS_ENABLED", False)


@pytest.fixture
def google_configured(monkeypatch):
    from app.core.config import settings
    from tests.google_fake import (
        CLIENT_ID,
        CLIENT_SECRET,
        KEY,
        LOGIN_REDIRECT_URI,
        REDIRECT_URI,
    )

    monkeypatch.setattr(settings, "GOOGLE_CLIENT_ID", CLIENT_ID)
    monkeypatch.setattr(settings, "GOOGLE_CLIENT_SECRET", CLIENT_SECRET)
    monkeypatch.setattr(settings, "GOOGLE_REDIRECT_URI", REDIRECT_URI)
    monkeypatch.setattr(settings, "GOOGLE_LOGIN_REDIRECT_URI", LOGIN_REDIRECT_URI)
    monkeypatch.setattr(settings, "CREDENTIALS_ENCRYPTION_KEY", KEY)


@pytest_asyncio.fixture
async def fake(google_configured, monkeypatch):
    """Google configured, and answered by tests/google_fake.py."""
    from aiohttp.test_utils import TestServer

    from app.modules.integrations import google
    from tests.google_fake import FakeGoogle

    fake = FakeGoogle()
    async with TestServer(fake.app()) as server:
        monkeypatch.setattr(google, "TOKEN_URL", str(server.make_url("/token")))
        monkeypatch.setattr(google, "REVOKE_URL", str(server.make_url("/revoke")))
        monkeypatch.setattr(google, "EVENTS_URL", str(server.make_url("/calendar/events")))
        monkeypatch.setattr(google, "CERTS_URL", str(server.make_url("/certs")))
        google.forget_keys()  # the keys of this fake, not another test's
        yield fake
        google.forget_keys()


@pytest_asyncio.fixture
async def mail_server(monkeypatch):
    """Emails on (#208), sent to tests/smtp_fake.py without TLS or login."""
    from app.core.config import settings
    from tests.smtp_fake import FakeSmtp

    server = FakeSmtp()
    await server.start()
    monkeypatch.setattr(settings, "SMTP_HOST", "127.0.0.1")
    monkeypatch.setattr(settings, "SMTP_PORT", server.port)
    monkeypatch.setattr(settings, "SMTP_SECURITY", "none")
    monkeypatch.setattr(settings, "SMTP_USERNAME", None)
    monkeypatch.setattr(settings, "SMTP_TIMEOUT_SECONDS", 5)
    monkeypatch.setattr(settings, "MAIL_FROM", "TaskFlow <noreply@taskflow.test>")
    monkeypatch.setattr(settings, "APP_URL", "http://app.test")
    try:
        yield server
    finally:
        await server.stop()


@pytest.fixture(autouse=True)
def fast_password_hashing(monkeypatch):
    """Cheap Argon2 parameters: hashing dominates test time otherwise."""
    from argon2 import PasswordHasher

    import app.core.security as security

    monkeypatch.setattr(security, "ph", PasswordHasher(time_cost=1, memory_cost=8, parallelism=1))


@pytest_asyncio.fixture
async def db_engine(migrated_database):
    # One engine per test, so its pooled connections never outlive the test's
    # event loop. The pool matters on Windows: there Postgres starts a process
    # for every connection (100-200 ms), and without a pool every request of a
    # test opened its own connection (#115).
    from app.core.config import settings

    # make_engine() connects to settings.DATABASE_URL, which is the test
    # database only because os.environ is set above before `app` is imported;
    # the DELETEs below must never reach another database.
    assert settings.DATABASE_URL == TEST_DATABASE_URL
    engine = make_engine()
    # DELETE, not TRUNCATE: on tables this small TRUNCATE costs about 200 ms
    # (new files for every table and index) against a few ms (#115). Children
    # go first, so no foreign key sees a missing parent. Ids are not reset
    # here; migrated_database restarts them once per session.
    async with engine.begin() as conn:
        for table in reversed(Base.metadata.sorted_tables):
            await conn.exec_driver_sql(f'DELETE FROM "{table.name}"')
    yield engine
    await engine.dispose()


@pytest_asyncio.fixture
async def client(db_engine):
    session_factory = async_sessionmaker(db_engine, expire_on_commit=False)

    async def override_get_session():
        async with session_factory() as session:
            yield session

    app.dependency_overrides[get_session] = override_get_session
    transport = httpx.ASGITransport(app=app)
    async with httpx.AsyncClient(transport=transport, base_url="http://test") as c:
        yield c
    app.dependency_overrides.clear()


async def _make_user(client: httpx.AsyncClient, email: str) -> dict:
    password = "tram-violet-36"
    reg = await client.post("/api/v1/auth/register", json={"email": email, "password": password})
    assert reg.status_code == 201, reg.text
    login = await client.post("/api/v1/auth/login", json={"email": email, "password": password})
    assert login.status_code == 200, login.text
    return {
        "id": reg.json()["id"],
        "email": email,
        "password": password,
        "headers": {"Authorization": f"Bearer {login.json()['access_token']}"},
    }


@pytest_asyncio.fixture
async def user(client):
    return await _make_user(client, "user@example.com")


@pytest_asyncio.fixture
async def other_user(client):
    """Second user, for data-isolation tests."""
    return await _make_user(client, "other@example.com")


@pytest.fixture
def auth_headers(user):
    return user["headers"]


@pytest.fixture
def other_auth_headers(other_user):
    return other_user["headers"]
