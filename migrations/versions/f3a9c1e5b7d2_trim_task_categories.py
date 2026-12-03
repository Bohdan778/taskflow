"""trim tasks.category

The API now trims categories and stores a blank one as NULL, and the list
filter compares exactly. Rows written before that may still carry spaces
(" work") or be blank, and would never match ?category=work. Clean them up
the same way the API does.

Revision ID: f3a9c1e5b7d2
Revises: e7a2b4c6d8f0
Create Date: 2026-12-04 10:00:00.000000

"""
from typing import Sequence, Union

from alembic import op

# revision identifiers, used by Alembic.
revision: str = 'f3a9c1e5b7d2'
down_revision: Union[str, Sequence[str], None] = 'e7a2b4c6d8f0'
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

# The ASCII whitespace Python's str.strip() removes (as the API does), not just
# spaces. Vertical tab is written \x0b: Postgres 16 has no \v escape and would
# read it as a plain "v", stripping it from categories such as "dev".
TRIMMED = r"NULLIF(btrim(category, E' \t\n\r\f\x0b'), '')"


def upgrade() -> None:
    op.execute(
        f"UPDATE tasks SET category = {TRIMMED} "
        f"WHERE category IS DISTINCT FROM {TRIMMED}"
    )


def downgrade() -> None:
    # The original spacing is gone and nothing depends on it: nothing to undo.
    pass
