import enum
from datetime import datetime

from sqlalchemy import DateTime, Enum, ForeignKey, String, Text, UniqueConstraint, func
from sqlalchemy.orm import Mapped, mapped_column

from app.core.database import Base

GOOGLE_CALENDAR = "google_calendar"
EMAIL_MAX = 320


class IntegrationStatus(enum.StrEnum):
    """connected, or reconnect_required: the service no longer accepts the
    stored token (the user took the access back), so they must connect
    again. The sync (#39) sets the latter."""

    CONNECTED = "connected"
    RECONNECT_REQUIRED = "reconnect_required"


class Integration(Base):
    """An external service a user connected (#38): one per user and provider.
    Disconnecting deletes the row, and the token with it."""

    __tablename__ = "integrations"
    __table_args__ = (
        UniqueConstraint("user_id", "provider", name="uq_integrations_user_id_provider"),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    # No index of its own: uq_integrations_user_id_provider starts with user_id.
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    provider: Mapped[str] = mapped_column(String(32))
    # The service's own stable id of the account: an email can change.
    account_id: Mapped[str] = mapped_column(String(255))
    # Only shown in Settings; None if the service did not say.
    account_email: Mapped[str | None] = mapped_column(String(EMAIL_MAX), default=None)
    # app/core/encryption.py. Access tokens live an hour and are not stored:
    # the refresh token gives new ones.
    encrypted_refresh_token: Mapped[str] = mapped_column(Text)
    status: Mapped[IntegrationStatus] = mapped_column(
        Enum(
            IntegrationStatus,
            name="integration_status",
            values_callable=lambda e: [m.value for m in e],
        ),
        default=IntegrationStatus.CONNECTED,
        server_default=IntegrationStatus.CONNECTED.value,
    )
    # Sync metadata, written by the sync (#39).
    last_synced_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), default=None)
    last_error: Mapped[str | None] = mapped_column(Text, default=None)
    connected_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now()
    )
