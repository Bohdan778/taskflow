"""users.email_verified_at and email_tokens: confirming emails, resetting passwords

For #208. A nullable column, no backfill: no existing address has been
confirmed, and its user is not held up, since only a forgotten password needs
a confirmed address; the app asks them to confirm it. A new table, no data to
carry over.

Revision ID: c4e6a8b0d2f4
Revises: b8d0f2a4c6e8
Create Date: 2026-12-22 23:30:00

"""

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "c4e6a8b0d2f4"
down_revision: Union[str, Sequence[str], None] = "b8d0f2a4c6e8"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None

purpose = sa.Enum("verify_email", "reset_password", name="email_token_purpose")


def upgrade() -> None:
    op.add_column(
        "users", sa.Column("email_verified_at", sa.DateTime(timezone=True), nullable=True)
    )
    op.create_table(
        "email_tokens",
        sa.Column("token_hash", sa.String(length=64), nullable=False),
        sa.Column("user_id", sa.Integer(), nullable=False),
        sa.Column("purpose", purpose, nullable=False),
        sa.Column("email", sa.String(length=255), nullable=False),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column(
            "created_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("token_hash"),
    )
    op.create_index(
        "uq_email_tokens_user_id_purpose", "email_tokens", ["user_id", "purpose"], unique=True
    )


def downgrade() -> None:
    op.drop_index("uq_email_tokens_user_id_purpose", table_name="email_tokens")
    op.drop_table("email_tokens")
    purpose.drop(op.get_bind(), checkfirst=False)
    op.drop_column("users", "email_verified_at")
