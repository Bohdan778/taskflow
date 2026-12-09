"""habits.created_at and users.created_at with a timezone

The API gave these two without an offset, every other time with one (#183).
Their values came from now() cast to a timestamp without a zone, that is the
database session's TimeZone, not UTC: on a database whose TimeZone is
Europe/Kyiv they are Kyiv local time. So they are read in the database's own
TimeZone, and nothing moves; a database running in UTC (the Docker image's
default) reads them as UTC. The app wrote them before its sessions were set
to UTC (#189), so that zone is the database's, which env.py reads before it
sets Alembic's session to UTC. Offline (--sql) there is none, and the plain
cast reads them in the TimeZone of the session that runs the script.

Revision ID: a8c2e4f6b0d1
Revises: c3e7a9b1d5f4
Create Date: 2026-12-09 03:10:00.000000

"""

from typing import Sequence, Union

from alembic import context, op

# revision identifiers, used by Alembic.
revision: str = "a8c2e4f6b0d1"
down_revision: Union[str, Sequence[str], None] = "c3e7a9b1d5f4"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

TABLES = ("users", "habits")


def _on_database_clock(column: str) -> str:
    """USING for the type change: the column read in the database's own
    TimeZone, both ways (timestamp <-> timestamptz)."""
    zone = context.config.attributes.get("database_timezone")
    if zone is None:
        return column
    quoted = zone.replace("'", "''")
    return f"{column} AT TIME ZONE '{quoted}'"


def upgrade() -> None:
    using = _on_database_clock("created_at")
    for table in TABLES:
        op.execute(f"ALTER TABLE {table} ALTER COLUMN created_at TYPE timestamptz USING {using}")


def downgrade() -> None:
    using = _on_database_clock("created_at")
    for table in TABLES:
        op.execute(f"ALTER TABLE {table} ALTER COLUMN created_at TYPE timestamp USING {using}")
