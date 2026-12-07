from datetime import datetime

from sqlalchemy import BigInteger, DateTime, ForeignKey, String, func
from sqlalchemy.orm import Mapped, mapped_column

from app.core.database import Base


class TelegramAccount(Base):
    """The Telegram account linked to a user (#30): at most one each way.

    telegram_user_id is who writes to the bot; chat_id is where the bot
    writes back (the private chat, the same number for a private chat, kept
    apart so reminders, #32, need not assume it). username is only shown in
    Settings: a Telegram user may have none, and may change it."""

    __tablename__ = "telegram_accounts"

    user_id: Mapped[int] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), primary_key=True
    )
    telegram_user_id: Mapped[int] = mapped_column(BigInteger, unique=True)
    chat_id: Mapped[int] = mapped_column(BigInteger)
    username: Mapped[str | None] = mapped_column(String(64), default=None)
    linked_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())


class TelegramLinkToken(Base):
    """A one-time link token, issued in Settings and sent back by the bot's
    /start. Only its SHA-256 is stored: the table alone cannot link anyone.
    Using it deletes the row; so does issuing the user a newer one."""

    __tablename__ = "telegram_link_tokens"

    token_hash: Mapped[str] = mapped_column(String(64), primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
