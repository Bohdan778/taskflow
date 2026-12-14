"""users: one account per email, whatever its case

For #251: Bob@example.com and bob@example.com are one mailbox, but the
unique index on email let each become an account. The unique index moves
to lower(email). The stored addresses stay as they were (login looks them
up by lower(email)), so the downgrade loses nothing.

Accounts whose emails differ only in case are separate accounts, each with
its own data: the migration does not choose which one stays. It says how
many addresses are shared and stops.

Revision ID: b5d7f9a1c3e5
Revises: c7900215c1cf
Create Date: 2026-12-15 12:00:00.000000

"""

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "b5d7f9a1c3e5"
down_revision: Union[str, Sequence[str], None] = "c7900215c1cf"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

SHARED = "SELECT lower(email) FROM users GROUP BY lower(email) HAVING count(*) > 1"


def upgrade() -> None:
    shared = op.get_bind().execute(sa.text(f"SELECT count(*) FROM ({SHARED}) AS s")).scalar_one()
    if shared:
        raise RuntimeError(
            f"Cannot make emails unique whatever their case: {shared} email addresses "
            f"belong to more than one account. List them with `{SHARED}`, keep one "
            "account for each address and run the migration again."
        )
    op.drop_index("ix_users_email", table_name="users")
    op.create_index("ix_users_email_lower", "users", [sa.text("lower(email)")], unique=True)


def downgrade() -> None:
    op.drop_index("ix_users_email_lower", table_name="users")
    op.create_index("ix_users_email", "users", ["email"], unique=True)
