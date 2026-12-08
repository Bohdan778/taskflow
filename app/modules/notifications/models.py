import enum
from datetime import datetime
from typing import Any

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
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.orm import Mapped, mapped_column

from app.core.database import Base


class NotificationStatus(enum.StrEnum):
    """pending -> queued -> sending -> sent, or back to pending to retry, or failed.

    pending: waits for next_attempt_at. queued: handed to the broker.
    sending: claimed by one worker, which is sending it now."""

    PENDING = "pending"
    QUEUED = "queued"
    SENDING = "sending"
    SENT = "sent"
    FAILED = "failed"


class Notification(Base):
    """A message to a user, delivered by the worker (app/worker.py) at
    scheduled_at. dedup_key names what the notification is about (for example
    "task_due:42:1796637600", the task and its deadline in epoch seconds,
    see app/modules/reminders/service.py): creating it again with the same key
    returns the existing row, so a reminder is never stored, nor sent, twice."""

    __tablename__ = "notifications"
    __table_args__ = (
        UniqueConstraint("user_id", "dedup_key", name="uq_notifications_user_id_dedup_key"),
        # What the dispatcher looks up: due pending rows, stale queued and sending ones.
        Index("ix_notifications_status_next_attempt_at", "status", "next_attempt_at"),
        CheckConstraint("attempts >= 0", name="ck_notifications_attempts"),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    # No index of its own: uq_notifications_user_id_dedup_key starts with user_id.
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    type: Mapped[str] = mapped_column(String(50))
    payload: Mapped[dict[str, Any]] = mapped_column(
        JSONB, default=dict, server_default=text("'{}'::jsonb")
    )
    dedup_key: Mapped[str] = mapped_column(String(255))
    scheduled_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    status: Mapped[NotificationStatus] = mapped_column(
        Enum(
            NotificationStatus,
            name="notification_status",
            values_callable=lambda e: [m.value for m in e],
        ),
        default=NotificationStatus.PENDING,
        server_default=NotificationStatus.PENDING.value,
    )
    attempts: Mapped[int] = mapped_column(default=0, server_default=text("0"))
    # When the next delivery attempt is due: scheduled_at, later after a failure.
    next_attempt_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    last_error: Mapped[str | None] = mapped_column(Text, default=None)
    sent_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), default=None)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    # Set by every status change, from the database clock: the dispatcher
    # finds queued and sending rows that stopped moving by it.
    updated_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
