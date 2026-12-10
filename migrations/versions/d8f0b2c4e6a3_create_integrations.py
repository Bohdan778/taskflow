"""integrations: external services users connected

For the Google Calendar connection (#38): the account, its refresh token
(encrypted by the app, the key is not in the database), status and sync
metadata. A new table, no data to carry over.

Revision ID: d8f0b2c4e6a3
Revises: b5d7f9a1c3e2
Create Date: 2026-12-11 12:00:00.000000

"""

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "d8f0b2c4e6a3"
down_revision: Union[str, Sequence[str], None] = "b5d7f9a1c3e2"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        "integrations",
        sa.Column("id", sa.Integer(), nullable=False),
        sa.Column("user_id", sa.Integer(), nullable=False),
        sa.Column("provider", sa.String(length=32), nullable=False),
        sa.Column("account_id", sa.String(length=255), nullable=False),
        sa.Column("account_email", sa.String(length=320), nullable=True),
        sa.Column("encrypted_refresh_token", sa.Text(), nullable=False),
        sa.Column(
            "status",
            sa.Enum("connected", "reconnect_required", name="integration_status"),
            server_default="connected",
            nullable=False,
        ),
        sa.Column("last_synced_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("last_error", sa.Text(), nullable=True),
        sa.Column(
            "connected_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("user_id", "provider", name="uq_integrations_user_id_provider"),
    )


def downgrade() -> None:
    op.drop_table("integrations")
    sa.Enum(name="integration_status").drop(op.get_bind())
