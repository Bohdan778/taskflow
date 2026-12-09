"""habits.created_at and users.created_at with a timezone

The API gave these two without an offset, every other time with one (#183).
Their values came from now() cast to a timestamp without a zone, that is the
database session's TimeZone, not UTC: on a database whose TimeZone is
Europe/Kyiv they are Kyiv local time. So they are converted with the plain
cast, which reads them in that same TimeZone, and nothing moves. A database
running in UTC (the Docker image's default) reads them as UTC. This holds
while Alembic's connection has the TimeZone the app wrote with: neither sets
one, so both get the database's; a session TimeZone set for only one of
them would move the values.

Revision ID: a8c2e4f6b0d1
Revises: c3e7a9b1d5f4
Create Date: 2026-12-09 03:10:00.000000

"""

from typing import Sequence, Union

from alembic import op

# revision identifiers, used by Alembic.
revision: str = "a8c2e4f6b0d1"
down_revision: Union[str, Sequence[str], None] = "c3e7a9b1d5f4"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

TABLES = ("users", "habits")


def upgrade() -> None:
    for table in TABLES:
        op.execute(f"ALTER TABLE {table} ALTER COLUMN created_at TYPE timestamptz")


def downgrade() -> None:
    for table in TABLES:
        op.execute(f"ALTER TABLE {table} ALTER COLUMN created_at TYPE timestamp")
