"""Helpers for tests that hold a database lock while a request runs."""

import asyncio

from sqlalchemy import text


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
