"""two_factor, two_factor_backup_codes, two_factor_logins

For #210: each user's authenticator app (secret encrypted, set up or turned
on), their backup codes (hashes only) and logins waiting for a code. Three
new tables, no data to carry over. Downgrading drops them: every account
logs in with the password alone again.

Revision ID: f1b3d5a7c9e2
Revises: e1a3c5e7b9d1
Create Date: 2026-12-23 14:00:00

"""

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "f1b3d5a7c9e2"
down_revision: Union[str, Sequence[str], None] = "e1a3c5e7b9d1"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        "two_factor",
        sa.Column("user_id", sa.Integer(), nullable=False),
        sa.Column("secret", sa.String(length=512), nullable=False),
        sa.Column("token_version", sa.Integer(), nullable=False),
        sa.Column(
            "created_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False
        ),
        sa.Column("enabled_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("last_step", sa.BigInteger(), nullable=True),
        sa.Column("failures", sa.Integer(), server_default=sa.text("0"), nullable=False),
        sa.Column("failures_since", sa.DateTime(timezone=True), nullable=True),
        sa.CheckConstraint("last_step >= 0", name="ck_two_factor_last_step"),
        sa.CheckConstraint("failures >= 0", name="ck_two_factor_failures"),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("user_id"),
    )
    op.create_table(
        "two_factor_backup_codes",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("user_id", sa.Integer(), nullable=False),
        sa.Column("code_hash", sa.String(length=64), nullable=False),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("code_hash"),
    )
    op.create_index(
        "ix_two_factor_backup_codes_user_id", "two_factor_backup_codes", ["user_id"], unique=False
    )
    op.create_table(
        "two_factor_logins",
        sa.Column("token_hash", sa.String(length=64), nullable=False),
        sa.Column("user_id", sa.Integer(), nullable=False),
        sa.Column("token_version", sa.Integer(), nullable=False),
        sa.Column("attempts", sa.Integer(), server_default=sa.text("0"), nullable=False),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.CheckConstraint("attempts >= 0", name="ck_two_factor_logins_attempts"),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("token_hash"),
    )
    op.create_index(
        "ix_two_factor_logins_expires_at", "two_factor_logins", ["expires_at"], unique=False
    )
    op.create_index("ix_two_factor_logins_user_id", "two_factor_logins", ["user_id"], unique=False)


def downgrade() -> None:
    op.drop_index("ix_two_factor_logins_user_id", table_name="two_factor_logins")
    op.drop_index("ix_two_factor_logins_expires_at", table_name="two_factor_logins")
    op.drop_table("two_factor_logins")
    op.drop_index("ix_two_factor_backup_codes_user_id", table_name="two_factor_backup_codes")
    op.drop_table("two_factor_backup_codes")
    op.drop_table("two_factor")
