from datetime import datetime

from sqlalchemy import BigInteger, DateTime, ForeignKey, Index, SmallInteger, String, Text, func
from sqlalchemy.orm import Mapped, mapped_column

from app.core.database import Base
from app.core.limits import description_check
from app.modules.tasks.schemas import TITLE_MAX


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


class TaskDraft(Base):
    """A task offered for a message sent or forwarded to the bot (#203),
    until Create or Cancel under it. Its buttons carry only the id: Telegram
    allows 64 bytes of callback data. Create deletes the row under a lock,
    so a second press finds nothing to create; a draft left unanswered is
    deleted a week later, when the user saves another."""

    __tablename__ = "telegram_task_drafts"
    __table_args__ = (
        description_check("telegram_task_drafts"),
        Index("ix_telegram_task_drafts_user_created", "user_id", "created_at"),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    chat_id: Mapped[int] = mapped_column(BigInteger)
    # The message the draft was made from: it gets a reaction on Create.
    source_message_id: Mapped[int] = mapped_column(BigInteger)
    title: Mapped[str] = mapped_column(String(TITLE_MAX))
    description: Mapped[str | None] = mapped_column(Text, default=None)
    priority: Mapped[int] = mapped_column(SmallInteger)
    due_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), default=None)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
