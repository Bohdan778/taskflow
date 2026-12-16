"""users: token_version, to end every session at once

For #237: an access token carries the token version of its user, and a
password change or a logout everywhere raises it, so every token made before
stops working. Existing users start at 0. Access tokens made before this
migration carry no version and stop working (they last
ACCESS_TOKEN_EXPIRE_MINUTES anyway): everyone logs in once more.
NOT NULL is added in three steps (nullable, backfill, NOT NULL).

Revision ID: 4f087c2cad62
Revises: b5d7f9a1c3e5
Create Date: 2026-12-16 00:30:00.000000

"""

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "4f087c2cad62"
down_revision: Union[str, Sequence[str], None] = "b5d7f9a1c3e5"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column("users", sa.Column("token_version", sa.Integer(), nullable=True))
    op.execute("UPDATE users SET token_version = 0")
    op.alter_column(
        "users",
        "token_version",
        existing_type=sa.Integer(),
        nullable=False,
        server_default=sa.text("0"),
    )
    op.create_check_constraint("ck_users_token_version", "users", "token_version >= 0")


def downgrade() -> None:
    op.drop_constraint("ck_users_token_version", "users", type_="check")
    op.drop_column("users", "token_version")
