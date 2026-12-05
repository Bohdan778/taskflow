"""schedule_events: no overlapping events of one user, end_time > start_time

The overlap check of the API was a plain SELECT before the write, so two
requests at the same time could both pass it (#23). Now the database refuses
the second one: an exclusion constraint over (user_id, [start_time,
end_time)). Adjacent events (one ends when the next starts) do not overlap.
It needs btree_gist for the `user_id WITH =` part (a trusted extension: the
database owner can create it).

Existing data is not changed. Events that already overlap, or end before
they start, stop the migration with their ids: move or delete them and run
it again.

Revision ID: c1e5a7b9d3f2
Revises: b8d4f6a2c1e3
Create Date: 2026-12-05 21:00:00.000000

"""

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "c1e5a7b9d3f2"
down_revision: Union[str, Sequence[str], None] = "b8d4f6a2c1e3"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

SHOWN = 20  # at most this many offending events / pairs in the error


def _stop_on_inverted_events(bind) -> None:
    # First: tstzrange() itself fails on such rows, with a less helpful error.
    ids = bind.execute(
        sa.text(
            "SELECT id FROM schedule_events WHERE end_time <= start_time ORDER BY id LIMIT :n"
        ),
        {"n": SHOWN},
    ).scalars()
    listed = ", ".join(map(str, ids))
    if listed:
        raise RuntimeError(
            f"Cannot add the schedule_events constraints: events {listed} have end_time "
            "not after start_time. Fix or delete them and run the migration again."
        )


def _stop_on_overlapping_events(bind) -> None:
    pairs = bind.execute(
        sa.text(
            "SELECT a.id, b.id FROM schedule_events a JOIN schedule_events b "
            "ON a.user_id = b.user_id AND a.id < b.id "
            "AND a.start_time < b.end_time AND b.start_time < a.end_time "
            "ORDER BY a.id, b.id LIMIT :n"
        ),
        {"n": SHOWN},
    ).all()
    if pairs:
        listed = "; ".join(f"{a} and {b}" for a, b in pairs)
        raise RuntimeError(
            "Cannot add the schedule_events overlap constraint: these events overlap "
            f"(ids): {listed}. Move or delete one event of each pair and run the "
            "migration again."
        )


def upgrade() -> None:
    bind = op.get_bind()
    _stop_on_inverted_events(bind)
    _stop_on_overlapping_events(bind)
    op.create_check_constraint(
        "ck_schedule_events_end_after_start", "schedule_events", "end_time > start_time"
    )
    op.execute("CREATE EXTENSION IF NOT EXISTS btree_gist")
    op.execute(
        "ALTER TABLE schedule_events ADD CONSTRAINT ex_schedule_events_no_overlap "
        "EXCLUDE USING gist (user_id WITH =, tstzrange(start_time, end_time, '[)') WITH &&)"
    )


def downgrade() -> None:
    op.drop_constraint("ex_schedule_events_no_overlap", "schedule_events")
    # btree_gist stays: upgrade used IF NOT EXISTS, so it may have been there
    # before (installed by a DBA, or in the template database), and dropping
    # it needs ownership. Leaving an unused extension is harmless.
    op.drop_constraint("ck_schedule_events_end_after_start", "schedule_events")
