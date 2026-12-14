"""Helpers for tests of requests that race with another transaction."""

import asyncio
from collections.abc import Awaitable

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession


async def blocked_by(conn, until_done: asyncio.Task, timeout: float = 5.0) -> bool:
    """Wait until another backend waits on a lock this connection holds.
    False if until_done finishes first (it did not wait) or on timeout."""
    loop = asyncio.get_running_loop()
    deadline = loop.time() + timeout
    while loop.time() < deadline and not until_done.done():
        # pg_stat_activity is a per-transaction snapshot: refresh it each time.
        await conn.execute(text("SELECT pg_stat_clear_snapshot()"))
        waiting = await conn.scalar(
            text(
                "SELECT count(*) FROM pg_stat_activity "
                "WHERE pg_backend_pid() = ANY(pg_blocking_pids(pid))"
            )
        )
        if waiting:
            return True
        await asyncio.sleep(0.05)
    return False


async def run_after_commit_of(conn, request: Awaitable):
    """Start the request while conn's transaction holds its locks, wait until
    the request waits on them, commit conn and return the request's result.

    A request without the fix under test either still waits (on its UPDATE,
    FK check or unique index), and then only its result tells it from a
    fixed one, or does not wait at all, and then the wait check here fails."""
    task = asyncio.ensure_future(request)
    try:
        assert await blocked_by(conn, until_done=task), "the request did not wait for conn"
        await conn.commit()
        return await asyncio.wait_for(task, timeout=10)
    finally:
        if not task.done():
            task.cancel()


def delete_all_after_commit(monkeypatch, db_engine, table: str) -> None:
    """From now on, every commit of a request is followed at once by another
    transaction deleting all rows of table: the narrowest window a concurrent
    DELETE can hit, between the request's commit and its response.

    Assumes a request commits once, after its change: an earlier commit
    (say, by a dependency) would delete the row before the change, and the
    request would answer 404 instead of 200."""
    original_commit = AsyncSession.commit

    async def commit(self):
        await original_commit(self)
        async with db_engine.begin() as conn:
            await conn.execute(text(f"DELETE FROM {table}"))

    monkeypatch.setattr(AsyncSession, "commit", commit)
