import enum
from datetime import datetime

from sqlalchemy import DateTime, Enum, ForeignKey, Index, String, func
from sqlalchemy.orm import Mapped, mapped_column

from app.core.database import Base


class EmailTokenPurpose(enum.StrEnum):
    VERIFY_EMAIL = "verify_email"
    RESET_PASSWORD = "reset_password"


class EmailToken(Base):
    """The token in the link of an email (#208): confirm the address, or set
    a new password. Only its SHA-256 is stored, so the table alone opens no
    link. The worker makes it when it sends the email, so it never waits in
    the notifications table either. A user has at most one of each purpose:
    a newer email replaces the token of the older one, and using a token
    deletes it. A password change, however made, deletes the reset token."""

    __tablename__ = "email_tokens"
    __table_args__ = (Index("uq_email_tokens_user_id_purpose", "user_id", "purpose", unique=True),)

    token_hash: Mapped[str] = mapped_column(String(64), primary_key=True)
    # No index of its own: uq_email_tokens_user_id_purpose starts with user_id.
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    purpose: Mapped[EmailTokenPurpose] = mapped_column(
        Enum(
            EmailTokenPurpose,
            name="email_token_purpose",
            values_callable=lambda e: [m.value for m in e],
        )
    )
    # The address the email went to: a token confirms that address only.
    email: Mapped[str] = mapped_column(String(255))
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
