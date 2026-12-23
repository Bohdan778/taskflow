"""two_factor_logins.by_password, two_factor_telegram_requests

For #391: whether a pending login began with the password (only those can be
confirmed in Telegram), and the messages the bot was asked to send about
them. Logins waiting now count as not begun with the password: they live
5 minutes. The default stays, for an API from before this revision.

Revision ID: a2c4e6b8d0f3
Revises: f1b3d5a7c9e2
Create Date: 2026-12-23 19:30:00

"""

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "a2c4e6b8d0f3"
down_revision: Union[str, Sequence[str], None] = "f1b3d5a7c9e2"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column("two_factor_logins", sa.Column("by_password", sa.Boolean(), nullable=True))
    op.execute("UPDATE two_factor_logins SET by_password = false")
    op.alter_column(
        "two_factor_logins",
        "by_password",
        existing_type=sa.Boolean(),
        nullable=False,
        server_default=sa.text("false"),
    )
    op.create_table(
        "two_factor_telegram_requests",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("user_id", sa.Integer(), nullable=False),
        sa.Column("login_hash", sa.String(length=64), nullable=False),
        sa.Column("telegram_user_id", sa.BigInteger(), nullable=False),
        sa.Column("number", sa.SmallInteger(), nullable=False),
        sa.Column("approved", sa.Boolean(), nullable=True),
        sa.Column(
            "created_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False
        ),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("login_hash"),
    )
    op.create_index(
        "ix_two_factor_telegram_requests_user_created",
        "two_factor_telegram_requests",
        ["user_id", "created_at"],
        unique=False,
    )


def downgrade() -> None:
    op.drop_index(
        "ix_two_factor_telegram_requests_user_created", table_name="two_factor_telegram_requests"
    )
    op.drop_table("two_factor_telegram_requests")
    op.drop_column("two_factor_logins", "by_password")
