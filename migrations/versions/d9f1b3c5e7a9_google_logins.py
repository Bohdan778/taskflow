"""google_logins, users.password_hash nullable, users.google_unlinked_at

For #209. A user who signs up with Google has no password until they set
one, so password_hash may be NULL; every existing user keeps theirs. A new
table and a nullable column, no data to carry over.

Downgrading gives a user without a password a hash of a random password
nobody knows, as password_hash cannot be NULL there: such a user can no
longer sign in with Google, and gets in again with Forgot password.

Revision ID: d9f1b3c5e7a9
Revises: c4e6a8b0d2f4
Create Date: 2026-12-23 01:00:00

"""

import secrets
from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op
from argon2 import PasswordHasher

# revision identifiers, used by Alembic.
revision: str = "d9f1b3c5e7a9"
down_revision: Union[str, Sequence[str], None] = "c4e6a8b0d2f4"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.alter_column("users", "password_hash", existing_type=sa.String(length=255), nullable=True)
    op.add_column(
        "users", sa.Column("google_unlinked_at", sa.DateTime(timezone=True), nullable=True)
    )
    op.create_table(
        "google_logins",
        sa.Column("user_id", sa.Integer(), nullable=False),
        sa.Column("account_id", sa.String(length=255), nullable=False),
        sa.Column("email", sa.String(length=320), nullable=True),
        sa.Column(
            "linked_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("user_id"),
        sa.UniqueConstraint("account_id"),
    )


def downgrade() -> None:
    op.drop_table("google_logins")
    op.drop_column("users", "google_unlinked_at")
    unusable = PasswordHasher().hash(secrets.token_urlsafe(32))
    op.execute(
        sa.text("UPDATE users SET password_hash = :hash WHERE password_hash IS NULL").bindparams(
            hash=unusable
        )
    )
    op.alter_column("users", "password_hash", existing_type=sa.String(length=255), nullable=False)
