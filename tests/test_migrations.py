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

# Each test recreates the scratch database and runs Alembic in a new Python
# process: more than half of a local run (#115). `pytest -m "not migrations"`
# skips them; CI runs them always.
pytestmark = pytest.mark.migrations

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
        "SELECT t.title, u.email FROM tasks t JOIN users u ON u.id = t.user_id ORDER BY t.title"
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


BEFORE_STATUS = "12c17048a8ff"  # tasks still have the boolean `completed` column


def _seed_tasks_with_completed():
    run_sql("INSERT INTO users (email, password_hash) VALUES ('u@x.com', 'h')")
    run_sql(
        "INSERT INTO tasks (title, due_date, priority, completed, user_id) VALUES "
        "('open', '2030-01-01', 3, false, 1), ('finished', '2030-01-02', 3, true, 1)"
    )


def test_status_migration_backfills_status_and_initial_history(scratch_db):
    assert alembic("upgrade", BEFORE_STATUS).returncode == 0
    _seed_tasks_with_completed()

    up = alembic("upgrade", "head")
    assert up.returncode == 0, up.stderr

    rows = run_sql("SELECT title, status::text AS s FROM tasks ORDER BY title")
    assert [(r["title"], r["s"]) for r in rows] == [
        ("finished", "done"),
        ("open", "todo"),
    ]
    history = run_sql(
        "SELECT t.title, h.old_status::text AS o, h.new_status::text AS n, "
        "h.changed_at = t.created_at AS at_creation "
        "FROM task_status_history h JOIN tasks t ON t.id = h.task_id ORDER BY t.title"
    )
    assert [(r["title"], r["o"], r["n"], r["at_creation"]) for r in history] == [
        ("finished", None, "done", True),
        ("open", None, "todo", True),
    ]
    columns = run_sql(
        "SELECT column_name FROM information_schema.columns WHERE table_name = 'tasks'"
    )
    assert "completed" not in {r["column_name"] for r in columns}


def test_status_migration_downgrade_restores_completed(scratch_db):
    assert alembic("upgrade", BEFORE_STATUS).returncode == 0
    _seed_tasks_with_completed()
    assert alembic("upgrade", "head").returncode == 0
    run_sql("UPDATE tasks SET status = 'archived' WHERE title = 'open'")

    down = alembic("downgrade", BEFORE_STATUS)
    assert down.returncode == 0, down.stderr

    rows = run_sql("SELECT title, completed FROM tasks ORDER BY title")
    assert [(r["title"], r["completed"]) for r in rows] == [
        ("finished", True),
        ("open", False),
    ]
    tables = {r["tablename"] for r in run_sql("SELECT tablename FROM pg_tables")}
    assert "task_status_history" not in tables
    enums = run_sql("SELECT typname FROM pg_type WHERE typname = 'task_status'")
    assert enums == []


BEFORE_FIELDS = "a3f1c9d2b7e4"  # tasks still have the date column `due_date`


def _seed_tasks_with_due_date():
    run_sql("INSERT INTO users (email, password_hash) VALUES ('u@x.com', 'h')")
    run_sql(
        "INSERT INTO tasks (title, due_date, priority, status, user_id) VALUES "
        "('a', '2030-01-15', 3, 'todo', 1), ('b', '2030-01-16', 3, 'done', 1), "
        "('c', '2030-01-17', 3, 'todo', 1)"
    )


def test_fields_migration_converts_due_date_without_losing_data(scratch_db):
    assert alembic("upgrade", BEFORE_FIELDS).returncode == 0
    _seed_tasks_with_due_date()

    up = alembic("upgrade", "head")
    assert up.returncode == 0, up.stderr

    rows = run_sql(
        "SELECT title, (due_at AT TIME ZONE 'UTC')::text AS utc, "
        "position::float AS pos, completed_at IS NOT NULL AS has_completed, "
        "updated_at IS NOT NULL AS has_updated "
        "FROM tasks ORDER BY title"
    )
    # Rule: the old date becomes the END of that day in UTC (23:59:59).
    assert [r["utc"] for r in rows] == [
        "2030-01-15 23:59:59",
        "2030-01-16 23:59:59",
        "2030-01-17 23:59:59",
    ]
    assert [r["pos"] for r in rows] == [1.0, 2.0, 3.0]
    assert [r["has_completed"] for r in rows] == [False, True, False]
    assert all(r["has_updated"] for r in rows)

    cols = run_sql(
        "SELECT column_name, data_type FROM information_schema.columns WHERE table_name = 'tasks'"
    )
    types = {r["column_name"]: r["data_type"] for r in cols}
    assert "due_date" not in types
    for name in ("created_at", "due_at", "start_at", "updated_at", "completed_at"):
        assert types[name] == "timestamp with time zone", name


def test_fields_migration_downgrade_restores_due_date(scratch_db):
    assert alembic("upgrade", BEFORE_FIELDS).returncode == 0
    _seed_tasks_with_due_date()
    assert alembic("upgrade", "head").returncode == 0

    down = alembic("downgrade", BEFORE_FIELDS)
    assert down.returncode == 0, down.stderr
    rows = run_sql("SELECT title, due_date::text AS d FROM tasks ORDER BY title")
    assert [(r["title"], r["d"]) for r in rows] == [
        ("a", "2030-01-15"),
        ("b", "2030-01-16"),
        ("c", "2030-01-17"),
    ]


def _seed_done_task_on_the_kyiv_clock():
    # now() wrote 01:02 on the database's Kyiv clock, 23:02 UTC the day before (#186).
    run_sql("INSERT INTO users (email, password_hash) VALUES ('u@x.com', 'h')")
    run_sql(
        "INSERT INTO tasks (title, due_date, priority, status, user_id, created_at) "
        "VALUES ('a', '2030-01-15', 3, 'done', 1, '2026-12-03 01:02:38')"
    )
    run_sql(
        "INSERT INTO task_status_history (task_id, new_status, changed_at) "
        "VALUES (1, 'done', '2026-12-03 01:02:38')"
    )


def test_fields_migration_reads_old_task_times_on_the_database_clock(scratch_db):
    """created_at and changed_at came from now() in the database's TimeZone,
    so that is the zone they are read in; reading them as UTC moved them (#186)."""
    _set_database_timezone("Europe/Kyiv")
    assert alembic("upgrade", BEFORE_FIELDS).returncode == 0
    _seed_done_task_on_the_kyiv_clock()

    up = alembic("upgrade", "head")
    assert up.returncode == 0, up.stderr

    task = run_sql(
        "SELECT (created_at AT TIME ZONE 'UTC')::text AS created, "
        "(updated_at AT TIME ZONE 'UTC')::text AS updated, "
        "(completed_at AT TIME ZONE 'UTC')::text AS completed FROM tasks"
    )[0]
    history = run_sql("SELECT (changed_at AT TIME ZONE 'UTC')::text AS t FROM task_status_history")
    assert dict(task) == {
        "created": "2026-12-02 23:02:38",
        "updated": "2026-12-02 23:02:38",
        "completed": "2026-12-02 23:02:38",
    }
    assert [r["t"] for r in history] == ["2026-12-02 23:02:38"]


def test_fields_migration_downgrade_restores_the_database_clock(scratch_db):
    _set_database_timezone("Europe/Kyiv")
    assert alembic("upgrade", BEFORE_FIELDS).returncode == 0
    _seed_done_task_on_the_kyiv_clock()
    assert alembic("upgrade", "head").returncode == 0
    # Pinned here too: reading them as UTC both ways would also round-trip.
    upgraded = run_sql("SELECT (created_at AT TIME ZONE 'UTC')::text AS t FROM tasks")
    assert [r["t"] for r in upgraded] == ["2026-12-02 23:02:38"]

    down = alembic("downgrade", BEFORE_FIELDS)
    assert down.returncode == 0, down.stderr

    rows = run_sql(
        "SELECT created_at::text AS t FROM tasks "
        "UNION ALL SELECT changed_at::text FROM task_status_history"
    )
    assert [r["t"] for r in rows] == ["2026-12-03 01:02:38", "2026-12-03 01:02:38"]


BEFORE_PROJECTS = "d5e9f2a1b3c4"  # no projects table, no tasks.project_id yet


def _seed_tasks():
    run_sql("INSERT INTO users (email, password_hash) VALUES ('u@x.com', 'h')")
    run_sql(
        "INSERT INTO tasks (title, priority, status, position, user_id) VALUES "
        "('a', 3, 'todo', 1, 1), ('b', 3, 'done', 2, 1)"
    )


def test_projects_migration_adds_table_and_nullable_project_id(scratch_db):
    assert alembic("upgrade", BEFORE_PROJECTS).returncode == 0
    _seed_tasks()

    up = alembic("upgrade", "head")
    assert up.returncode == 0, up.stderr

    assert run_sql("SELECT to_regclass('public.projects')::text AS t")[0]["t"] == "projects"
    col = run_sql(
        "SELECT is_nullable FROM information_schema.columns "
        "WHERE table_name = 'tasks' AND column_name = 'project_id'"
    )
    assert [r["is_nullable"] for r in col] == ["YES"]
    idx = run_sql(
        "SELECT indexdef FROM pg_indexes WHERE tablename = 'tasks' "
        "AND indexdef LIKE '%(project_id)%'"
    )
    assert len(idx) == 1
    rows = run_sql("SELECT title, project_id FROM tasks ORDER BY title")
    assert [(r["title"], r["project_id"]) for r in rows] == [("a", None), ("b", None)]


def test_projects_migration_downgrade_removes_everything(scratch_db):
    assert alembic("upgrade", "head").returncode == 0

    down = alembic("downgrade", BEFORE_PROJECTS)
    assert down.returncode == 0, down.stderr
    assert run_sql("SELECT to_regclass('public.projects')::text AS t")[0]["t"] is None
    cols = run_sql("SELECT column_name FROM information_schema.columns WHERE table_name = 'tasks'")
    assert "project_id" not in {r["column_name"] for r in cols}
    assert run_sql("SELECT typname FROM pg_type WHERE typname = 'project_status'") == []

    assert alembic("upgrade", "head").returncode == 0


BEFORE_CATEGORY_TRIM = "e7a2b4c6d8f0"  # categories may still carry spaces


def test_category_trim_migration_cleans_existing_rows(scratch_db):
    assert alembic("upgrade", BEFORE_CATEGORY_TRIM).returncode == 0
    run_sql("INSERT INTO users (email, password_hash) VALUES ('u@x.com', 'h')")
    run_sql(
        "INSERT INTO tasks (title, priority, status, position, user_id, category) "
        "VALUES ('padded', 3, 'todo', 1, 1, ' work  '), "
        "('blank', 3, 'todo', 2, 1, E' \t\n '), ('empty', 3, 'todo', 3, 1, ''), "
        "('clean', 3, 'todo', 4, 1, 'home'), ('none', 3, 'todo', 5, 1, NULL), "
        # Vertical tab is trimmed, the letter v is not.
        "('vtab', 3, 'todo', 6, 1, E'\\x0bvdev ')"
    )

    up = alembic("upgrade", "head")
    assert up.returncode == 0, up.stderr

    rows = run_sql("SELECT title, category FROM tasks ORDER BY position")
    assert [(r["title"], r["category"]) for r in rows] == [
        ("padded", "work"),
        ("blank", None),
        ("empty", None),
        ("clean", "home"),
        ("none", None),
        ("vtab", "vdev"),
    ]


BEFORE_SETTINGS = "f3a9c1e5b7d2"  # no user_settings table yet


def test_settings_migration_backfills_utc_for_existing_users(scratch_db):
    assert alembic("upgrade", BEFORE_SETTINGS).returncode == 0
    run_sql("INSERT INTO users (email, password_hash) VALUES ('a@x.com', 'h'), ('b@x.com', 'h')")

    up = alembic("upgrade", "head")
    assert up.returncode == 0, up.stderr

    rows = run_sql(
        "SELECT u.email, s.timezone FROM user_settings s "
        "JOIN users u ON u.id = s.user_id ORDER BY u.email"
    )
    assert [(r["email"], r["timezone"]) for r in rows] == [("a@x.com", "UTC"), ("b@x.com", "UTC")]


def test_settings_migration_downgrade_removes_table(scratch_db):
    assert alembic("upgrade", "head").returncode == 0
    exists = run_sql("SELECT to_regclass('public.user_settings')::text AS t")
    assert exists[0]["t"] == "user_settings"

    down = alembic("downgrade", BEFORE_SETTINGS)
    assert down.returncode == 0, down.stderr
    assert run_sql("SELECT to_regclass('public.user_settings')::text AS t")[0]["t"] is None

    assert alembic("upgrade", "head").returncode == 0


def test_settings_rows_are_deleted_with_their_user(scratch_db):
    assert alembic("upgrade", "head").returncode == 0
    run_sql("INSERT INTO users (email, password_hash) VALUES ('u@x.com', 'h')")
    run_sql("INSERT INTO user_settings (user_id) SELECT id FROM users")

    run_sql("DELETE FROM users")

    assert run_sql("SELECT count(*) AS n FROM user_settings")[0]["n"] == 0


BEFORE_EVENT_TASK = "1aecec0dc4c2"  # schedule_events: naive times, no task_id


def _seed_naive_event():
    run_sql("INSERT INTO users (email, password_hash) VALUES ('u@x.com', 'h')")
    run_sql(
        "INSERT INTO schedule_events (user_id, title, start_time, end_time) "
        "VALUES (1, 'old', '2030-01-15 10:00', '2030-01-15 11:30')"
    )


def test_event_migration_reads_old_times_as_utc_and_adds_nullable_links(scratch_db):
    assert alembic("upgrade", BEFORE_EVENT_TASK).returncode == 0
    _seed_naive_event()

    up = alembic("upgrade", "head")
    assert up.returncode == 0, up.stderr

    rows = run_sql(
        "SELECT title, (start_time AT TIME ZONE 'UTC')::text AS s, "
        "(end_time AT TIME ZONE 'UTC')::text AS e, task_id, external_event_id "
        "FROM schedule_events"
    )
    assert [tuple(r.values()) for r in rows] == [
        ("old", "2030-01-15 10:00:00", "2030-01-15 11:30:00", None, None)
    ]
    cols = run_sql(
        "SELECT column_name, data_type, is_nullable FROM information_schema.columns "
        "WHERE table_name = 'schedule_events'"
    )
    info = {r["column_name"]: (r["data_type"], r["is_nullable"]) for r in cols}
    assert info["start_time"] == ("timestamp with time zone", "NO")
    assert info["end_time"] == ("timestamp with time zone", "NO")
    assert info["task_id"] == ("integer", "YES")
    assert info["external_event_id"][1] == "YES"
    idx = run_sql(
        "SELECT indexdef FROM pg_indexes WHERE tablename = 'schedule_events' "
        "AND indexdef LIKE '%(task_id)%'"
    )
    assert len(idx) == 1


def test_event_migration_downgrade_restores_naive_utc_times(scratch_db):
    assert alembic("upgrade", BEFORE_EVENT_TASK).returncode == 0
    _seed_naive_event()
    assert alembic("upgrade", "head").returncode == 0

    down = alembic("downgrade", BEFORE_EVENT_TASK)
    assert down.returncode == 0, down.stderr

    rows = run_sql("SELECT start_time::text AS s, end_time::text AS e FROM schedule_events")
    assert [(r["s"], r["e"]) for r in rows] == [("2030-01-15 10:00:00", "2030-01-15 11:30:00")]
    cols = run_sql(
        "SELECT column_name FROM information_schema.columns WHERE table_name = 'schedule_events'"
    )
    assert not {r["column_name"] for r in cols} & {"task_id", "external_event_id"}


def test_deleting_a_task_unlinks_its_events(scratch_db):
    assert alembic("upgrade", "head").returncode == 0
    run_sql("INSERT INTO users (email, password_hash) VALUES ('u@x.com', 'h')")
    run_sql(
        "INSERT INTO tasks (title, priority, status, position, user_id) "
        "VALUES ('t', 3, 'todo', 1, 1)"
    )
    run_sql(
        "INSERT INTO schedule_events (user_id, title, start_time, end_time, task_id) "
        "VALUES (1, 'e', '2030-01-15 10:00Z', '2030-01-15 11:00Z', 1)"
    )

    run_sql("DELETE FROM tasks")

    rows = run_sql("SELECT title, task_id FROM schedule_events")
    assert [(r["title"], r["task_id"]) for r in rows] == [("e", None)]


BEFORE_NO_OVERLAP = "b8d4f6a2c1e3"  # schedule_events without overlap / range constraints
_EVENT = (
    "INSERT INTO schedule_events (user_id, title, start_time, end_time) "
    "VALUES ($1, $2, $3::text::timestamptz, $4::text::timestamptz)"
)


def _two_users():
    run_sql("INSERT INTO users (email, password_hash) VALUES ('a@x.com', 'h'), ('b@x.com', 'h')")


def test_overlap_constraint_rejects_overlap_and_allows_adjacent(scratch_db):
    assert alembic("upgrade", "head").returncode == 0
    _two_users()
    run_sql(_EVENT, 1, "first", "2030-01-15 10:00Z", "2030-01-15 11:00Z")

    with pytest.raises(asyncpg.exceptions.ExclusionViolationError):
        run_sql(_EVENT, 1, "overlap", "2030-01-15 10:59Z", "2030-01-15 12:00Z")
    with pytest.raises(asyncpg.exceptions.CheckViolationError):
        run_sql(_EVENT, 1, "inverted", "2030-01-16 11:00Z", "2030-01-16 10:00Z")
    run_sql(_EVENT, 1, "adjacent", "2030-01-15 11:00Z", "2030-01-15 12:00Z")
    run_sql(_EVENT, 2, "other user", "2030-01-15 10:00Z", "2030-01-15 11:00Z")

    rows = run_sql("SELECT title FROM schedule_events ORDER BY id")
    assert [r["title"] for r in rows] == ["first", "adjacent", "other user"]


def test_overlap_migration_stops_on_existing_overlaps(scratch_db):
    """Events that already overlap (the old check had a race) are not
    changed or deleted: the migration names them and stops."""
    assert alembic("upgrade", BEFORE_NO_OVERLAP).returncode == 0
    _two_users()
    run_sql(_EVENT, 1, "a", "2030-01-15 10:00Z", "2030-01-15 11:00Z")
    run_sql(_EVENT, 1, "b", "2030-01-15 10:30Z", "2030-01-15 11:30Z")
    run_sql(_EVENT, 2, "same slot, other user", "2030-01-15 10:00Z", "2030-01-15 11:00Z")

    up = alembic("upgrade", "head")

    assert up.returncode != 0
    assert "overlap" in up.stderr
    assert "1 and 2" in up.stderr, up.stderr
    assert len(run_sql("SELECT id FROM schedule_events")) == 3
    version = run_sql("SELECT version_num FROM alembic_version")[0]["version_num"]
    assert version == BEFORE_NO_OVERLAP


def test_overlap_migration_stops_on_events_that_end_before_they_start(scratch_db):
    assert alembic("upgrade", BEFORE_NO_OVERLAP).returncode == 0
    _two_users()
    run_sql(_EVENT, 1, "ok", "2030-01-15 10:00Z", "2030-01-15 11:00Z")
    run_sql(_EVENT, 1, "inverted", "2030-01-16 11:00Z", "2030-01-16 10:00Z")

    up = alembic("upgrade", "head")

    assert up.returncode != 0
    assert "events 2 have end_time not after start_time" in up.stderr, up.stderr
    version = run_sql("SELECT version_num FROM alembic_version")[0]["version_num"]
    assert version == BEFORE_NO_OVERLAP


def test_overlap_migration_downgrade_removes_constraints(scratch_db):
    assert alembic("upgrade", "head").returncode == 0

    down = alembic("downgrade", BEFORE_NO_OVERLAP)
    assert down.returncode == 0, down.stderr

    names = run_sql(
        "SELECT conname FROM pg_constraint WHERE conrelid = 'schedule_events'::regclass"
    )
    assert not {r["conname"] for r in names} & {
        "ex_schedule_events_no_overlap",
        "ck_schedule_events_end_after_start",
    }
    # The extension may have been there before the upgrade (installed by a
    # DBA, or in the template database): the downgrade leaves it.
    assert run_sql("SELECT extname FROM pg_extension WHERE extname = 'btree_gist'")
    _two_users()
    run_sql(_EVENT, 1, "a", "2030-01-15 10:00Z", "2030-01-15 11:00Z")
    run_sql(_EVENT, 1, "b", "2030-01-15 10:30Z", "2030-01-15 11:30Z")  # allowed again
    assert len(run_sql("SELECT id FROM schedule_events")) == 2


BEFORE_WORK_HOURS = "c1e5a7b9d3f2"  # user_settings has only timezone


def test_work_hours_migration_gives_existing_users_the_defaults(scratch_db):
    assert alembic("upgrade", BEFORE_WORK_HOURS).returncode == 0
    run_sql("INSERT INTO users (email, password_hash) VALUES ('a@x.com', 'h')")
    run_sql("INSERT INTO user_settings (user_id, timezone) VALUES (1, 'Europe/Kyiv')")

    up = alembic("upgrade", "head")
    assert up.returncode == 0, up.stderr

    rows = run_sql(
        "SELECT timezone, work_day_start::text AS s, work_day_end::text AS e, work_days "
        "FROM user_settings"
    )
    assert [tuple(r.values()) for r in rows] == [
        ("Europe/Kyiv", "09:00:00", "18:00:00", [1, 2, 3, 4, 5])
    ]
    nullable = run_sql(
        "SELECT column_name, is_nullable FROM information_schema.columns "
        "WHERE table_name = 'user_settings' AND column_name LIKE 'work%'"
    )
    assert {r["is_nullable"] for r in nullable} == {"NO"}
    with pytest.raises(asyncpg.exceptions.CheckViolationError):
        run_sql("UPDATE user_settings SET work_day_end = '08:00'")
    for bad in ("'{}'", "'{0}'", "'{8}'"):
        with pytest.raises(asyncpg.exceptions.CheckViolationError):
            run_sql(f"UPDATE user_settings SET work_days = {bad}")


BEFORE_MIDNIGHT_END = "e9b3d5f7a1c2"  # the working day must end after it starts


def _settings_row(start: str, end: str) -> None:
    run_sql("INSERT INTO users (email, password_hash) VALUES ('a@x.com', 'h')")
    run_sql(
        "INSERT INTO user_settings (user_id, work_day_start, work_day_end) "
        f"VALUES (1, '{start}', '{end}')"
    )


def _hours() -> list[tuple]:
    rows = run_sql("SELECT work_day_start::text AS s, work_day_end::text AS e FROM user_settings")
    return [tuple(r.values()) for r in rows]


def test_midnight_end_migration_allows_a_day_that_ends_at_midnight(scratch_db):
    assert alembic("upgrade", BEFORE_MIDNIGHT_END).returncode == 0
    _settings_row("16:00", "23:59")

    up = alembic("upgrade", "head")
    assert up.returncode == 0, up.stderr

    assert _hours() == [("16:00:00", "23:59:00")]  # existing hours are kept
    run_sql("UPDATE user_settings SET work_day_end = '00:00'")
    run_sql("UPDATE user_settings SET work_day_start = '00:00'")  # the whole day
    assert _hours() == [("00:00:00", "00:00:00")]
    for start, end in (("22:00", "06:00"), ("09:00", "09:00")):
        with pytest.raises(asyncpg.exceptions.CheckViolationError):
            run_sql(f"UPDATE user_settings SET work_day_start = '{start}', work_day_end = '{end}'")


def test_midnight_end_migration_downgrade_ends_the_day_at_23_59(scratch_db):
    assert alembic("upgrade", "head").returncode == 0
    _settings_row("16:00", "00:00")

    down = alembic("downgrade", BEFORE_MIDNIGHT_END)
    assert down.returncode == 0, down.stderr

    # The old CHECK has no 24:00: 23:59 was the way to say it.
    assert _hours() == [("16:00:00", "23:59:00")]
    with pytest.raises(asyncpg.exceptions.CheckViolationError):
        run_sql("UPDATE user_settings SET work_day_end = '00:00'")


def test_midnight_end_migration_downgrade_keeps_a_day_that_starts_at_23_59(scratch_db):
    assert alembic("upgrade", "head").returncode == 0
    _settings_row("23:59", "00:00")

    down = alembic("downgrade", BEFORE_MIDNIGHT_END)
    assert down.returncode == 0, down.stderr

    assert _hours() == [("23:59:00", "23:59:59.999999")]  # the last moment of the day


def test_midnight_end_migration_downgrade_keeps_a_day_that_starts_at_the_last_moment(
    scratch_db,
):
    assert alembic("upgrade", "head").returncode == 0
    _settings_row("23:59:59.999999", "00:00")

    down = alembic("downgrade", BEFORE_MIDNIGHT_END)
    assert down.returncode == 0, down.stderr

    # No later end exists: the start moves back the least it can.
    assert _hours() == [("23:59:59.999998", "23:59:59.999999")]


def test_work_hours_migration_downgrade_drops_the_columns(scratch_db):
    assert alembic("upgrade", "head").returncode == 0

    down = alembic("downgrade", BEFORE_WORK_HOURS)
    assert down.returncode == 0, down.stderr

    cols = run_sql(
        "SELECT column_name FROM information_schema.columns WHERE table_name = 'user_settings'"
    )
    assert not [r["column_name"] for r in cols if r["column_name"].startswith("work")]


BEFORE_CREATED_AT_TZ = "c3e7a9b1d5f4"  # habits and users created_at without a zone


def _set_database_timezone(zone: str) -> None:
    """The scratch database's TimeZone: what now() was cast with when it
    filled a created_at without a zone."""

    async def _set():
        conn = await asyncpg.connect(ADMIN_DSN)
        try:
            await conn.execute(f"ALTER DATABASE \"{SCRATCH_NAME}\" SET TimeZone = '{zone}'")
        finally:
            await conn.close()

    asyncio.run(_set())


def _seed_naive_created_at():
    # 02:53 on the database's Kyiv clock is 00:53 UTC (#183).
    run_sql(
        "INSERT INTO users (email, password_hash, created_at) "
        "VALUES ('u@x.com', 'h', '2026-12-09 02:53:12')"
    )
    run_sql(
        "INSERT INTO habits (user_id, name, created_at) VALUES (1, 'Run', '2026-12-09 02:53:12')"
    )


def _created_at_utc() -> list[str]:
    rows = run_sql(
        "SELECT (created_at AT TIME ZONE 'UTC')::text AS t FROM users "
        "UNION ALL SELECT (created_at AT TIME ZONE 'UTC')::text FROM habits"
    )
    return [r["t"] for r in rows]


def test_created_at_migration_reads_old_times_on_the_database_clock(scratch_db):
    """now() filled the old columns in the database's TimeZone, so that is
    the zone they are read in; reading them as UTC would move them (#183)."""
    _set_database_timezone("Europe/Kyiv")
    assert alembic("upgrade", BEFORE_CREATED_AT_TZ).returncode == 0
    _seed_naive_created_at()

    up = alembic("upgrade", "head")
    assert up.returncode == 0, up.stderr

    assert _created_at_utc() == ["2026-12-09 00:53:12", "2026-12-09 00:53:12"]
    cols = run_sql(
        "SELECT table_name, data_type FROM information_schema.columns "
        "WHERE column_name = 'created_at' AND table_name IN ('users', 'habits')"
    )
    assert {r["data_type"] for r in cols} == {"timestamp with time zone"}


def test_created_at_migration_downgrade_restores_the_database_clock(scratch_db):
    _set_database_timezone("Europe/Kyiv")
    assert alembic("upgrade", BEFORE_CREATED_AT_TZ).returncode == 0
    _seed_naive_created_at()
    assert alembic("upgrade", "head").returncode == 0

    down = alembic("downgrade", BEFORE_CREATED_AT_TZ)
    assert down.returncode == 0, down.stderr

    rows = run_sql(
        "SELECT created_at::text AS t FROM users UNION ALL SELECT created_at::text FROM habits"
    )
    assert [r["t"] for r in rows] == ["2026-12-09 02:53:12", "2026-12-09 02:53:12"]


# Alembic as `alembic upgrade head` runs it, with the migration context
# reporting the session's TimeZone and the zone env.py kept.
_REPORT_MIGRATION_SESSION = """
from alembic import command
from alembic.config import Config
from alembic.runtime.migration import MigrationContext

run = MigrationContext.run_migrations


def report(self, **kw):
    zone = self.connection.exec_driver_sql("SHOW TimeZone").scalar()
    print("session:", zone, "database:", self.config.attributes.get("database_timezone"))
    return run(self, **kw)


MigrationContext.run_migrations = report
command.upgrade(Config("alembic.ini"), "head")
"""


def test_migrations_run_in_utc_on_a_database_in_another_zone(scratch_db):
    """Alembic's session runs in UTC whatever the database's TimeZone, and
    the database's own zone is kept for the old migrations (#189)."""
    _set_database_timezone("Europe/Kyiv")
    run = subprocess.run(
        [sys.executable, "-c", _REPORT_MIGRATION_SESSION],
        cwd=ROOT,
        env={**os.environ, "DATABASE_URL": SCRATCH_URL},
        capture_output=True,
        text=True,
    )
    assert run.returncode == 0, run.stderr
    assert "session: UTC database: Europe/Kyiv" in run.stdout.splitlines()


BEFORE_HABIT_SCHEDULE = "b9e1d3f5a7c2"  # habits have only a name and a description


def _seed_habits():
    run_sql("INSERT INTO users (email, password_hash) VALUES ('a@x.com', 'h'), ('b@x.com', 'h')")
    # Ids out of step between the users: each user's order starts at 1.
    run_sql(
        "INSERT INTO habits (user_id, name) VALUES "
        "(1, 'Read'), (2, 'Theirs'), (1, 'Run'), (1, 'Swim')"
    )
    run_sql("INSERT INTO habit_logs (habit_id, log_date) VALUES (1, '2026-12-01')")


def test_habit_schedule_migration_keeps_existing_habits_daily_in_their_order(scratch_db):
    assert alembic("upgrade", BEFORE_HABIT_SCHEDULE).returncode == 0
    _seed_habits()

    up = alembic("upgrade", "head")
    assert up.returncode == 0, up.stderr

    rows = run_sql(
        "SELECT name, user_id, sort_order, frequency_type::text AS f, frequency_value AS v, "
        "time_of_day::text AS t, color, icon, archived_at FROM habits ORDER BY id"
    )
    assert [tuple(r.values()) for r in rows] == [
        ("Read", 1, 1, "daily", None, "anytime", None, None, None),
        ("Theirs", 2, 1, "daily", None, "anytime", None, None, None),
        ("Run", 1, 2, "daily", None, "anytime", None, None, None),
        ("Swim", 1, 3, "daily", None, "anytime", None, None, None),
    ]
    assert run_sql("SELECT count(*) AS n FROM habit_logs")[0]["n"] == 1


def test_habit_schedule_migration_rejects_a_frequency_that_does_not_add_up(scratch_db):
    assert alembic("upgrade", BEFORE_HABIT_SCHEDULE).returncode == 0
    _seed_habits()
    assert alembic("upgrade", "head").returncode == 0

    for frequency in ("'daily', 2", "'weekly_count', NULL", "'weekly_count', 7", "'weekdays', 0"):
        with pytest.raises(asyncpg.CheckViolationError):
            run_sql(
                "INSERT INTO habits (user_id, name, sort_order, time_of_day, "
                f"frequency_type, frequency_value) VALUES (1, 'x', 9, 'anytime', {frequency})"
            )


def test_habit_schedule_migration_downgrade_keeps_the_habits(scratch_db):
    assert alembic("upgrade", BEFORE_HABIT_SCHEDULE).returncode == 0
    _seed_habits()
    assert alembic("upgrade", "head").returncode == 0

    down = alembic("downgrade", BEFORE_HABIT_SCHEDULE)
    assert down.returncode == 0, down.stderr

    assert [r["name"] for r in run_sql("SELECT name FROM habits ORDER BY id")] == [
        "Read",
        "Theirs",
        "Run",
        "Swim",
    ]
    columns = {
        r["column_name"]
        for r in run_sql(
            "SELECT column_name FROM information_schema.columns WHERE table_name = 'habits'"
        )
    }
    assert columns == {"id", "user_id", "name", "description", "created_at"}
    enums = run_sql(
        "SELECT typname FROM pg_type WHERE typname IN ('habit_frequency', 'habit_time_of_day')"
    )
    assert enums == []


BEFORE_HABIT_TARGETS = "c7e1a3f5b9d2"  # habits have a schedule, a mark is one a day


def test_habit_targets_migration_keeps_habits_and_marks_as_they_were(scratch_db):
    assert alembic("upgrade", BEFORE_HABIT_SCHEDULE).returncode == 0
    _seed_habits()
    assert alembic("upgrade", BEFORE_HABIT_TARGETS).returncode == 0

    up = alembic("upgrade", "head")
    assert up.returncode == 0, up.stderr

    assert [r["target"] for r in run_sql("SELECT target FROM habits ORDER BY id")] == [1] * 4
    assert [tuple(r.values()) for r in run_sql("SELECT habit_id, count FROM habit_logs")] == [
        (1, 1)
    ]
    for query in (
        "UPDATE habits SET target = 0",
        "UPDATE habits SET target = 101",
        "UPDATE habit_logs SET count = 0",
    ):
        with pytest.raises(asyncpg.CheckViolationError):
            run_sql(query)


def test_habit_targets_migration_downgrade_keeps_only_the_days_done(scratch_db):
    """Before the targets any mark was a day done: a day short of its target
    must not come back as one."""
    assert alembic("upgrade", BEFORE_HABIT_SCHEDULE).returncode == 0
    _seed_habits()
    assert alembic("upgrade", "head").returncode == 0
    # Swim (id 4) needs 3 a day: done on the 1st, one short on the 2nd.
    run_sql("UPDATE habits SET target = 3 WHERE id = 4")
    run_sql(
        "INSERT INTO habit_logs (habit_id, log_date, count) VALUES "
        "(4, '2026-12-01', 3), (4, '2026-12-02', 2)"
    )

    down = alembic("downgrade", BEFORE_HABIT_TARGETS)
    assert down.returncode == 0, down.stderr

    rows = run_sql("SELECT habit_id, log_date::text AS d FROM habit_logs ORDER BY id")
    assert [tuple(r.values()) for r in rows] == [(1, "2026-12-01"), (4, "2026-12-01")]
    columns = {
        (r["table_name"], r["column_name"])
        for r in run_sql(
            "SELECT table_name, column_name FROM information_schema.columns "
            "WHERE table_name IN ('habits', 'habit_logs')"
        )
    }
    assert ("habits", "target") not in columns
    assert ("habit_logs", "count") not in columns


# --- #253: description length checks --------------------------------------------

BEFORE_DESCRIPTION_CHECKS = "e5a7c9b1d3f6"
_TASK_WITH = (
    "INSERT INTO tasks (title, priority, status, position, user_id, description) "
    "VALUES ('t', 3, 'todo', 1, 1, repeat('d', $1::int))"
)


def test_description_migration_adds_checks(scratch_db):
    assert alembic("upgrade", "head").returncode == 0
    run_sql("INSERT INTO users (email, password_hash) VALUES ('u@x.com', 'h')")
    run_sql(_TASK_WITH, 5000)

    with pytest.raises(asyncpg.exceptions.CheckViolationError, match="ck_tasks_description"):
        run_sql(_TASK_WITH, 5001)
    with pytest.raises(asyncpg.exceptions.CheckViolationError, match="ck_projects_description"):
        run_sql(
            "INSERT INTO projects (user_id, name, status, description) "
            "VALUES (1, 'p', 'active', repeat('d', 5001))"
        )

    down = alembic("downgrade", BEFORE_DESCRIPTION_CHECKS)
    assert down.returncode == 0, down.stderr
    run_sql(_TASK_WITH, 5001)


def test_description_migration_stops_on_existing_long_descriptions(scratch_db):
    """A description over the limit is the user's text: the migration names
    the tables that hold such rows and stops, rather than cut it."""
    assert alembic("upgrade", BEFORE_DESCRIPTION_CHECKS).returncode == 0
    run_sql("INSERT INTO users (email, password_hash) VALUES ('u@x.com', 'h')")
    run_sql(_TASK_WITH, 5001)
    run_sql(_TASK_WITH, 6000)

    up = alembic("upgrade", "head")

    assert up.returncode != 0
    assert "tasks: 2" in up.stderr, up.stderr
    assert "5000" in up.stderr
    lengths = run_sql("SELECT char_length(description) AS n FROM tasks ORDER BY id")
    assert [r["n"] for r in lengths] == [5001, 6000]
    version = run_sql("SELECT version_num FROM alembic_version")[0]["version_num"]
    assert version == BEFORE_DESCRIPTION_CHECKS


# --- #251: one account per email, whatever its case ---------------------------

BEFORE_EMAIL_CASE = "c7900215c1cf"
_USER = "INSERT INTO users (email, password_hash) VALUES ($1, 'h')"


def _emails() -> list[str]:
    return [r["email"] for r in run_sql("SELECT email FROM users ORDER BY id")]


def test_email_case_migration_keeps_stored_emails_and_makes_case_variants_unique(scratch_db):
    assert alembic("upgrade", BEFORE_EMAIL_CASE).returncode == 0
    run_sql(_USER, "Bob@example.com")

    up = alembic("upgrade", "head")

    assert up.returncode == 0, up.stderr
    # The stored address is the user's: kept as it was, found by lower(email).
    assert _emails() == ["Bob@example.com"]
    with pytest.raises(asyncpg.exceptions.UniqueViolationError, match="ix_users_email_lower"):
        run_sql(_USER, "bob@example.com")


def test_email_case_migration_downgrade_compares_emails_as_they_are_again(scratch_db):
    assert alembic("upgrade", "head").returncode == 0
    run_sql(_USER, "Bob@example.com")

    down = alembic("downgrade", BEFORE_EMAIL_CASE)

    assert down.returncode == 0, down.stderr
    run_sql(_USER, "bob@example.com")
    with pytest.raises(asyncpg.exceptions.UniqueViolationError, match="ix_users_email"):
        run_sql(_USER, "bob@example.com")


def test_email_case_migration_stops_on_accounts_that_differ_only_in_case(scratch_db):
    """Accounts that share an address are separate accounts, each with its own
    data: the migration does not choose which one stays. It says how many
    addresses are shared and stops."""
    assert alembic("upgrade", BEFORE_EMAIL_CASE).returncode == 0
    existing = [
        "Bob@example.com",
        "bob@example.com",
        "BOB@example.com",
        "Ann@example.com",
        "ann@example.com",
        "carl@example.com",
    ]
    for email in existing:
        run_sql(_USER, email)

    up = alembic("upgrade", "head")

    assert up.returncode != 0
    assert "shared by more than one account: 2." in up.stderr, up.stderr
    assert _emails() == existing
    version = run_sql("SELECT version_num FROM alembic_version")[0]["version_num"]
    assert version == BEFORE_EMAIL_CASE


# --- #237: a token version per user ------------------------------------------

BEFORE_TOKEN_VERSION = "b5d7f9a1c3e5"


def test_token_version_migration_gives_existing_users_version_0(scratch_db):
    assert alembic("upgrade", BEFORE_TOKEN_VERSION).returncode == 0
    run_sql(_USER, "ann@example.com")

    up = alembic("upgrade", "head")

    assert up.returncode == 0, up.stderr
    rows = run_sql("SELECT email, token_version FROM users")
    assert [(r["email"], r["token_version"]) for r in rows] == [("ann@example.com", 0)]
    run_sql(_USER, "bob@example.com")  # a new user gets the default too
    versions = run_sql("SELECT token_version FROM users WHERE email = 'bob@example.com'")
    assert versions[0]["token_version"] == 0
    with pytest.raises(asyncpg.exceptions.NotNullViolationError):
        run_sql("UPDATE users SET token_version = NULL")
    with pytest.raises(asyncpg.exceptions.CheckViolationError):
        run_sql("UPDATE users SET token_version = -1")


def test_token_version_migration_downgrade_drops_the_column(scratch_db):
    assert alembic("upgrade", "head").returncode == 0
    run_sql(_USER, "ann@example.com")

    down = alembic("downgrade", BEFORE_TOKEN_VERSION)

    assert down.returncode == 0, down.stderr
    columns = run_sql(
        "SELECT column_name FROM information_schema.columns "
        "WHERE table_name = 'users' AND column_name = 'token_version'"
    )
    assert columns == []
    assert [r["email"] for r in run_sql("SELECT email FROM users")] == ["ann@example.com"]


BEFORE_SAME_USER_KEYS = "c2e4a6b8d0f1"  # tasks.project_id and events.task_id: plain FKs


def _two_users_with_crossed_links():
    """User 1's task in user 2's project, and user 2's event linked to
    user 1's task: what the API never writes."""
    run_sql("INSERT INTO users (email, password_hash) VALUES ('a@x.com', 'h'), ('b@x.com', 'h')")
    run_sql("INSERT INTO projects (user_id, name, status) VALUES (1, 'mine', 'active')")
    run_sql("INSERT INTO projects (user_id, name, status) VALUES (2, 'theirs', 'active')")
    run_sql(
        "INSERT INTO tasks (title, priority, status, position, user_id, project_id) "
        "VALUES ('own', 3, 'todo', 1, 1, 1), ('crossed', 3, 'todo', 2, 1, 2)"
    )
    run_sql(
        "INSERT INTO schedule_events (user_id, title, start_time, end_time, task_id) VALUES "
        "(1, 'own', '2030-01-01 09:00Z', '2030-01-01 10:00Z', 1), "
        "(2, 'crossed', '2030-01-01 09:00Z', '2030-01-01 10:00Z', 1)"
    )


def test_same_user_keys_migration_clears_crossed_links(scratch_db):
    assert alembic("upgrade", BEFORE_SAME_USER_KEYS).returncode == 0
    _two_users_with_crossed_links()

    up = alembic("upgrade", "head")
    assert up.returncode == 0, up.stderr

    tasks = run_sql("SELECT title, project_id FROM tasks ORDER BY id")
    assert [(r["title"], r["project_id"]) for r in tasks] == [("own", 1), ("crossed", None)]
    events = run_sql("SELECT title, task_id FROM schedule_events ORDER BY id")
    assert [(r["title"], r["task_id"]) for r in events] == [("own", 1), ("crossed", None)]
    assert "1 task project(s), 1 event task(s)" in up.stdout + up.stderr


def test_same_user_keys_refuse_another_users_rows(scratch_db):
    assert alembic("upgrade", "head").returncode == 0
    run_sql("INSERT INTO users (email, password_hash) VALUES ('a@x.com', 'h'), ('b@x.com', 'h')")
    run_sql("INSERT INTO projects (user_id, name, status) VALUES (2, 'theirs', 'active')")
    run_sql(
        "INSERT INTO tasks (title, priority, status, position, user_id) "
        "VALUES ('t', 3, 'todo', 1, 1)"
    )

    with pytest.raises(asyncpg.ForeignKeyViolationError):
        run_sql("UPDATE tasks SET project_id = 1")
    with pytest.raises(asyncpg.ForeignKeyViolationError):
        run_sql(
            "INSERT INTO schedule_events (user_id, title, start_time, end_time, task_id) "
            "VALUES (2, 'e', '2030-01-01 09:00Z', '2030-01-01 10:00Z', 1)"
        )


def test_same_user_keys_clear_only_the_link_on_delete(scratch_db):
    assert alembic("upgrade", "head").returncode == 0
    run_sql("INSERT INTO users (email, password_hash) VALUES ('a@x.com', 'h')")
    run_sql("INSERT INTO projects (user_id, name, status) VALUES (1, 'p', 'active')")
    run_sql(
        "INSERT INTO tasks (title, priority, status, position, user_id, project_id) "
        "VALUES ('in project', 3, 'todo', 1, 1, 1), ('linked', 3, 'todo', 2, 1, NULL)"
    )
    run_sql(
        "INSERT INTO schedule_events (user_id, title, start_time, end_time, task_id) "
        "VALUES (1, 'e', '2030-01-01 09:00Z', '2030-01-01 10:00Z', 2)"
    )

    run_sql("DELETE FROM projects")
    run_sql("DELETE FROM tasks WHERE id = 2")

    [task] = run_sql("SELECT user_id, project_id FROM tasks")
    assert (task["user_id"], task["project_id"]) == (1, None)
    [event] = run_sql("SELECT user_id, task_id FROM schedule_events")
    assert (event["user_id"], event["task_id"]) == (1, None)


def test_same_user_keys_migration_downgrade(scratch_db):
    assert alembic("upgrade", "head").returncode == 0
    down = alembic("downgrade", BEFORE_SAME_USER_KEYS)
    assert down.returncode == 0, down.stderr
    names = run_sql(
        "SELECT conname FROM pg_constraint WHERE conrelid IN "
        "('tasks'::regclass, 'schedule_events'::regclass, 'projects'::regclass) "
        "AND contype IN ('f', 'u') ORDER BY conname"
    )
    assert [r["conname"] for r in names] == [
        "fk_tasks_project_id_projects",
        "projects_user_id_fkey",
        "schedule_events_task_id_fkey",
        "schedule_events_user_id_fkey",
        "tasks_user_id_fkey",
    ]
    assert alembic("upgrade", "head").returncode == 0


def _content_storage() -> str:
    [row] = run_sql(
        "SELECT attstorage FROM pg_attribute "
        "WHERE attrelid = 'task_attachments'::regclass AND attname = 'content'"
    )
    return row["attstorage"].decode() if isinstance(row["attstorage"], bytes) else row["attstorage"]


def test_attachment_content_is_stored_uncompressed(scratch_db):
    """substring() of a download chunk reads only its own pieces (#329)."""
    assert alembic("upgrade", "head").returncode == 0
    assert _content_storage() == "e"  # EXTERNAL

    assert alembic("downgrade", BEFORE_SAME_USER_KEYS).returncode == 0
    assert _content_storage() == "x"  # EXTENDED, PostgreSQL's default for bytea


def test_pending_logins_from_before_were_not_by_password(scratch_db):
    """A login that was waiting when #391 came does not offer Telegram, and
    the API from before it can still add one."""
    assert alembic("upgrade", "f1b3d5a7c9e2").returncode == 0
    run_sql("INSERT INTO users (email, password_hash) VALUES ('a@example.com', 'h')")
    insert = (
        "INSERT INTO two_factor_logins (token_hash, user_id, token_version, expires_at) "
        "SELECT $1, id, 0, now() FROM users"
    )
    run_sql(insert, "before")
    up = alembic("upgrade", "head")
    assert up.returncode == 0, up.stderr
    run_sql(insert, "after")
    rows = run_sql("SELECT by_password FROM two_factor_logins")
    assert [r["by_password"] for r in rows] == [False, False]
