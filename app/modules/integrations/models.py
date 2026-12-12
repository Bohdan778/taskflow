import enum
from datetime import datetime

from sqlalchemy import (
    CheckConstraint,
    DateTime,
    Enum,
    ForeignKey,
    Index,
    String,
    Text,
    UniqueConstraint,
    func,
    text,
)
from sqlalchemy.orm import Mapped, mapped_column

from app.core.database import Base
from app.modules.schedule.models import EXTERNAL_ID_MAX

GOOGLE_CALENDAR = "google_calendar"
EMAIL_MAX = 320


class IntegrationStatus(enum.StrEnum):
    """connected, or reconnect_required: the service no longer accepts the
    stored token (the user took the access back, or the calendar permission),
    so they must connect again. The sync (#39) sets the latter."""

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
    # Written by the sync (#39): when it last copied an event to Google, and
    # what went wrong since then, if anything (None after a sync that failed
    # nothing).
    last_synced_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), default=None)
    last_error: Mapped[str | None] = mapped_column(Text, default=None)
    connected_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now()
    )


class CalendarSyncJob(Base):
    """An event whose copy in the user's Google Calendar is out of date (#39):
    created, changed or deleted since the last sync. One per event: a change
    while one waits bumps its version, so a sync that read the event before
    the change leaves the job for the next round (app/modules/integrations/sync.py).

    Rows are written only for users with a Google integration, and forgotten
    when they disconnect. The event may be gone (deleted): event_id is no
    foreign key, and external_event_id keeps the Google id to delete."""

    __tablename__ = "calendar_sync_jobs"
    __table_args__ = (
        UniqueConstraint("event_id", name="uq_calendar_sync_jobs_event_id"),
        # The sync looks up due jobs; disconnecting removes a user's.
        Index("ix_calendar_sync_jobs_next_attempt_at", "next_attempt_at"),
        Index("ix_calendar_sync_jobs_user_id", "user_id"),
        CheckConstraint("attempts >= 0", name="ck_calendar_sync_jobs_attempts"),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    event_id: Mapped[int]
    # The deleted event's id in Google; None for an event that still exists
    # (its own row has it) or was never sent.
    external_event_id: Mapped[str | None] = mapped_column(String(EXTERNAL_ID_MAX), default=None)
    version: Mapped[int] = mapped_column(default=1, server_default=text("1"))
    # Failed attempts since the last change: they set the wait (retry_delay).
    attempts: Mapped[int] = mapped_column(default=0, server_default=text("0"))
    # Due from then: now, or later after a failure.
    next_attempt_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now()
    )
    # Held by a sync until then; None: free. Apart from next_attempt_at, which
    # a change makes due at once: the change must not hand the job to a
    # second sync while the first one is still writing the event to Google.
    claimed_until: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), default=None)
    # Why the last attempt failed, while the job waits for a retry: the
    # integration's last_error stays while any job has one.
    last_error: Mapped[str | None] = mapped_column(Text, default=None)
