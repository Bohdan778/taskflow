"""The database session's TimeZone is UTC whatever the server says (#189).

SQL that turns a timestamptz into a date or a time without a zone (::date,
date_trunc, a cast to timestamp) works in the session's TimeZone. The local
dev database runs in Europe/Kiev, the Docker image in UTC, a hosted one in
anything; so the app and Alembic set the session's zone themselves.
"""

import asyncio
from urllib.parse import urlsplit

import asyncpg
import pytest
from sqlalchemy import DateTime, text
from sqlalchemy.ext.asyncio import create_async_engine

import app.models  # noqa: F401  (every table in Base.metadata)
from app.core import database
from tests.conftest import TEST_DATABASE_URL

TEST_DSN = TEST_DATABASE_URL.replace("+asyncpg", "")
TEST_DB_NAME = urlsplit(TEST_DATABASE_URL).path.lstrip("/")


async def _alter_test_database(setting: str) -> None:
    conn = await asyncpg.connect(TEST_DSN)
    try:
        await conn.execute(f'ALTER DATABASE "{TEST_DB_NAME}" {setting}')
    finally:
        await conn.close()


async def _plain_connection_timezone() -> str:
    conn = await asyncpg.connect(TEST_DSN)
    try:
        return await conn.fetchval("SHOW TimeZone")
    finally:
        await conn.close()


@pytest.fixture
def database_in_kyiv(migrated_database):
    """The test database's own TimeZone is Europe/Kyiv while the test runs:
    CI's server runs in UTC, where a session in UTC would prove nothing."""
    asyncio.run(_alter_test_database("SET TimeZone = 'Europe/Kyiv'"))
    try:
        assert asyncio.run(_plain_connection_timezone()) == "Europe/Kyiv"
        yield
    finally:
        asyncio.run(_alter_test_database("RESET TimeZone"))


async def test_app_sessions_run_in_utc_on_a_database_in_another_zone(database_in_kyiv):
    # Pooled connections opened before the database changed keep its old zone.
    await database.engine.dispose()
    try:
        sessions = database.get_session()
        session = await anext(sessions)
        assert await session.scalar(text("SHOW TimeZone")) == "UTC"
        await sessions.aclose()
    finally:
        await database.engine.dispose()


async def test_engines_for_the_worker_and_the_bot_run_in_utc(database_in_kyiv):
    engine = database.make_engine()
    try:
        async with engine.connect() as conn:
            assert await conn.scalar(text("SHOW TimeZone")) == "UTC"
    finally:
        await engine.dispose()


async def test_migrations_get_utc_and_the_zone_old_values_were_written_in(database_in_kyiv):
    """Alembic's session runs in UTC too, but the migrations that turned
    columns without a zone into timestamptz read them in the zone now()
    wrote them in: the database's own (#183, #186)."""
    engine = create_async_engine(TEST_DATABASE_URL)  # as env.py makes it
    try:
        async with engine.connect() as conn:
            assert await database.use_utc_session(conn) == "Europe/Kyiv"
            # The migrations run in a transaction of their own after it.
            async with conn.begin():
                assert await conn.scalar(text("SHOW TimeZone")) == "UTC"
    finally:
        await engine.dispose()


def test_every_datetime_column_keeps_its_timezone():
    """A column without a zone stores the session's wall clock, not a moment:
    that moved times in #183 and #186."""
    datetimes = [
        f"{table.name}.{column.name}"
        for table in database.Base.metadata.sorted_tables
        for column in table.columns
        if isinstance(column.type, DateTime)
    ]
    naive = [
        f"{table.name}.{column.name}"
        for table in database.Base.metadata.sorted_tables
        for column in table.columns
        if isinstance(column.type, DateTime) and not column.type.timezone
    ]
    assert len(datetimes) >= 20  # the check sees the real models
    assert naive == []
