"""Migration chain checks on a scratch database (never the main test DB).

Covers: upgrade on an empty DB, models/migrations drift (`alembic check`),
downgrade of every revision, and upgrade on a DB that already contains data.
"""

import asyncio
import os
import subprocess
import sys
from urllib.parse import urlsplit, urlunsplit

import asyncpg
import pytest

from tests.conftest import ROOT, TEST_DATABASE_URL

_parts = urlsplit(TEST_DATABASE_URL)
SCRATCH_NAME = _parts.path.lstrip("/").removesuffix("_test") + "_migrations_test"
SCRATCH_URL = urlunsplit(_parts._replace(path="/" + SCRATCH_NAME))
ADMIN_DSN = urlunsplit(_parts._replace(path="/postgres")).replace("+asyncpg", "")
SCRATCH_DSN = SCRATCH_URL.replace("+asyncpg", "")

USERS_EXIST = "d247920e1c8e"  # users table exists, tasks still have no user_id


def alembic(*args: str) -> subprocess.CompletedProcess:
    return subprocess.run(
        [sys.executable, "-m", "alembic", *args],
        cwd=ROOT,
        env={**os.environ, "DATABASE_URL": SCRATCH_URL},
        capture_output=True,
        text=True,
    )


def run_sql(query: str, *args):
    async def _run():
        conn = await asyncpg.connect(SCRATCH_DSN)
        try:
            return await conn.fetch(query, *args)
        finally:
            await conn.close()

    return asyncio.run(_run())


@pytest.fixture
def scratch_db():
    async def _recreate():
        conn = await asyncpg.connect(ADMIN_DSN)
        try:
            await conn.execute(f'DROP DATABASE IF EXISTS "{SCRATCH_NAME}"')
            await conn.execute(f'CREATE DATABASE "{SCRATCH_NAME}"')
        finally:
            await conn.close()

    asyncio.run(_recreate())
    yield


def test_upgrade_check_downgrade_and_upgrade_again(scratch_db):
    up = alembic("upgrade", "head")
    assert up.returncode == 0, up.stderr

    drift = alembic("check")
    assert drift.returncode == 0, drift.stdout + drift.stderr

    down = alembic("downgrade", "base")
    assert down.returncode == 0, down.stderr
    left = run_sql(
        "SELECT tablename FROM pg_tables WHERE schemaname = 'public' "
        "AND tablename <> 'alembic_version'"
    )
    assert left == []

    again = alembic("upgrade", "head")
    assert again.returncode == 0, again.stderr


def test_every_revision_can_be_downgraded_one_step_at_a_time(scratch_db):
    assert alembic("upgrade", "head").returncode == 0
    history = alembic("history")
    steps = history.stdout.count("->")
    assert steps >= 6
    for _ in range(steps):
        r = alembic("downgrade", "-1")
        assert r.returncode == 0, r.stderr


def test_upgrade_keeps_existing_tasks_and_assigns_earliest_user(scratch_db):
    assert alembic("upgrade", USERS_EXIST).returncode == 0
    run_sql(
        "INSERT INTO users (email, password_hash) VALUES ('first@x.com', 'h'), "
        "('second@x.com', 'h')"
    )
    run_sql(
        "INSERT INTO tasks (title, due_date, priority, completed) VALUES "
        "('old 1', '2030-01-01', 3, false), ('old 2', '2030-01-02', 3, true)"
    )

    up = alembic("upgrade", "head")
    assert up.returncode == 0, up.stderr

    rows = run_sql(
        "SELECT t.title, u.email FROM tasks t JOIN users u ON u.id = t.user_id "
        "ORDER BY t.title"
    )
    assert [(r["title"], r["email"]) for r in rows] == [
        ("old 1", "first@x.com"),
        ("old 2", "first@x.com"),
    ]


def test_upgrade_fails_clearly_when_tasks_have_no_possible_owner(scratch_db):
    assert alembic("upgrade", USERS_EXIST).returncode == 0
    run_sql(
        "INSERT INTO tasks (title, due_date, priority, completed) "
        "VALUES ('orphan', '2030-01-01', 3, false)"
    )

    up = alembic("upgrade", "head")
    assert up.returncode != 0
    assert "have no owner" in up.stderr

    # Nothing was half-applied and no data was lost.
    assert run_sql("SELECT title FROM tasks")[0]["title"] == "orphan"
    version = run_sql("SELECT version_num FROM alembic_version")[0]["version_num"]
    assert version == USERS_EXIST
