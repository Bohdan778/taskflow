from typing import Any

from sqlalchemy import text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import (
    AsyncConnection,
    AsyncEngine,
    async_sessionmaker,
    create_async_engine,
)
from sqlalchemy.orm import DeclarativeBase

from app.core.config import settings

# Postgres INTEGER is 32-bit. Cap with INT_MAX every client value that goes
# into a query as an integer (column values such as minutes, offsets):
# a larger one makes asyncpg fail with a 500 instead of a 422.
INT_MAX = 2**31 - 1
# Primary keys are INTEGER, so larger ids can never exist: cap ids with ID_MAX.
ID_MAX = INT_MAX
# The same limit for a BIGINT column (Telegram ids).
BIGINT_MAX = 2**63 - 1

# Every session runs in UTC, whatever the server's TimeZone (#189): SQL that
# turns a timestamptz into a date or a time without a zone (::date,
# date_trunc, a cast to timestamp) works in the session's zone, and the dev
# database runs in Europe/Kiev, the Docker image in UTC, a hosted one in
# anything. Stored moments do not depend on it: every time column has a zone.
UTC_SESSION = {"server_settings": {"timezone": "UTC"}}

# SQLSTATEs of the constraint violations a service turns into its own error.
UNIQUE_VIOLATION = "23505"
EXCLUSION_VIOLATION = "23P01"
CHECK_VIOLATION = "23514"


def violates(e: IntegrityError, sqlstate: str, constraint: str) -> bool:
    """Whether the database refused the write because of this constraint or
    unique index, not some other one. e.orig is the driver adapter's error;
    asyncpg's own, with the constraint name, is its cause."""
    driver_error = e.orig.__cause__ if e.orig is not None else None
    return (
        getattr(e.orig, "sqlstate", None) == sqlstate
        and getattr(driver_error, "constraint_name", None) == constraint
    )


def make_engine(**kwargs: Any) -> AsyncEngine:
    """An engine for settings.DATABASE_URL whose sessions run in UTC: the
    app's, the worker's and the bot's."""
    return create_async_engine(settings.DATABASE_URL, connect_args=UTC_SESSION, **kwargs)


async def use_utc_session(connection: AsyncConnection) -> str:
    """Switch the connection to UTC and return the TimeZone it had, the
    database's own; for Alembic (migrations/env.py), whose old migrations
    read times without a zone in the zone now() wrote them in (#189)."""
    zone = await connection.scalar(text("SHOW TimeZone"))
    await connection.execute(text("SET TimeZone TO 'UTC'"))
    # Ends the transaction autobegin opened: Alembic takes one still open for
    # an external transaction, never commits it, and the migrations roll back.
    await connection.commit()
    return str(zone)


engine = make_engine(echo=settings.ENV == "dev")

SessionLocal = async_sessionmaker(engine, expire_on_commit=False)


class Base(DeclarativeBase):
    pass


async def get_session():
    async with SessionLocal() as session:
        yield session
