"""passkeys, passkey_users, passkey_ceremonies

For #211: the passkeys that sign users in, each user's passkey user
handle, and the challenges of passkey ceremonies under way. Three new tables, no data to carry over. Downgrading
drops them: the passkeys stay in the users' password managers, but no
longer sign in, and users log in with their password or Google.

Revision ID: e1a3c5e7b9d1
Revises: d9f1b3c5e7a9
Create Date: 2026-12-23 10:00:00

"""

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

# revision identifiers, used by Alembic.
revision: str = "e1a3c5e7b9d1"
down_revision: Union[str, Sequence[str], None] = "d9f1b3c5e7a9"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        "passkeys",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("user_id", sa.Integer(), nullable=False),
        sa.Column("credential_id", sa.LargeBinary(), nullable=False),
        sa.Column("user_handle", sa.LargeBinary(), nullable=False),
        sa.Column("public_key", sa.LargeBinary(), nullable=False),
        sa.Column("sign_count", sa.BigInteger(), nullable=False),
        sa.Column(
            "transports",
            postgresql.ARRAY(sa.String(length=32)),
            server_default=sa.text("'{}'"),
            nullable=False,
        ),
        sa.Column("name", sa.String(length=64), nullable=False),
        sa.Column("backed_up", sa.Boolean(), server_default=sa.text("false"), nullable=False),
        sa.Column(
            "created_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False
        ),
        sa.Column("last_used_at", sa.DateTime(timezone=True), nullable=True),
        sa.CheckConstraint(
            "octet_length(credential_id) BETWEEN 1 AND 1023",
            name="ck_passkeys_credential_id_length",
        ),
        sa.CheckConstraint(
            "octet_length(user_handle) BETWEEN 1 AND 64", name="ck_passkeys_user_handle_length"
        ),
        sa.CheckConstraint(
            "octet_length(public_key) BETWEEN 1 AND 2048", name="ck_passkeys_public_key_length"
        ),
        sa.CheckConstraint(
            "sign_count BETWEEN 0 AND 4294967295", name="ck_passkeys_sign_count_range"
        ),
        sa.CheckConstraint("char_length(name) BETWEEN 1 AND 64", name="ck_passkeys_name_length"),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("credential_id"),
    )
    op.create_index("ix_passkeys_user_id", "passkeys", ["user_id"], unique=False)
    op.create_table(
        "passkey_users",
        sa.Column("user_id", sa.Integer(), nullable=False),
        sa.Column("user_handle", sa.LargeBinary(), nullable=False),
        sa.CheckConstraint(
            "octet_length(user_handle) BETWEEN 1 AND 64",
            name="ck_passkey_users_user_handle_length",
        ),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("user_id"),
        sa.UniqueConstraint("user_handle"),
    )
    op.create_table(
        "passkey_ceremonies",
        sa.Column("id_hash", sa.String(length=64), nullable=False),
        sa.Column("purpose", sa.String(length=16), nullable=False),
        sa.Column("challenge", sa.LargeBinary(), nullable=False),
        sa.Column("user_id", sa.Integer(), nullable=True),
        sa.Column("user_handle", sa.LargeBinary(), nullable=True),
        sa.Column("token_version", sa.Integer(), nullable=True),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.CheckConstraint(
            "purpose IN ('register', 'login')", name="ck_passkey_ceremonies_purpose"
        ),
        sa.CheckConstraint(
            "(purpose = 'register') = (user_id IS NOT NULL AND user_handle IS NOT NULL"
            " AND token_version IS NOT NULL)",
            name="ck_passkey_ceremonies_register_user",
        ),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id_hash"),
    )
    op.create_index(
        "ix_passkey_ceremonies_expires_at", "passkey_ceremonies", ["expires_at"], unique=False
    )


def downgrade() -> None:
    op.drop_index("ix_passkey_ceremonies_expires_at", table_name="passkey_ceremonies")
    op.drop_table("passkey_ceremonies")
    op.drop_table("passkey_users")
    op.drop_index("ix_passkeys_user_id", table_name="passkeys")
    op.drop_table("passkeys")
