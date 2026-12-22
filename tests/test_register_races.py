"""Two registrations of one email at the same time (#302).

Whatever the timing, the database keeps one account per email, in any case
(ix_users_email_lower), and the request that loses answers 409, never 500."""

import pytest
from sqlalchemy import text

from tests.locks import run_after_commit_of

URL = "/api/v1/auth/register"
PASSWORD = "tram-violet-36"


async def _user_count(db_engine) -> int:
    async with db_engine.connect() as conn:
        return await conn.scalar(text("SELECT count(*) FROM users"))


@pytest.mark.parametrize("theirs", ["bob@example.com", "Bob@Example.com"])
async def test_an_uncommitted_registration_of_the_email_makes_it_409(client, db_engine, theirs):
    """Another transaction has inserted the user but not yet committed. The
    check for a taken email cannot see that row, so the request goes on to
    its INSERT, which waits on the unique index and, after the commit,
    fails: the request used to answer 500. An address stored before #251
    may keep upper-case letters, hence the second case."""
    async with db_engine.connect() as conn:
        await conn.execute(
            text("INSERT INTO users (email, password_hash) VALUES (:email, 'x')"),
            {"email": theirs},
        )
        r = await run_after_commit_of(
            conn, client.post(URL, json={"email": "bob@example.com", "password": PASSWORD})
        )
    assert r.status_code == 409, r.text
    assert r.json()["error"]["message"] == "Email already registered"
    assert await _user_count(db_engine) == 1
