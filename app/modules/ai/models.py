from datetime import datetime

from sqlalchemy import DateTime, ForeignKey, String, Text, UniqueConstraint, func
from sqlalchemy.orm import Mapped, mapped_column

from app.core.database import Base

PROVIDER_MAX = 32
# The last characters of the key, shown in Settings so the user can tell
# which key is saved. Never more: the rest is the secret.
KEY_HINT_LENGTH = 4


class AIProviderConfig(Base):
    """A user's own key for an AI provider (#33, BYOK): one per user and
    provider. The key is encrypted with CREDENTIALS_ENCRYPTION_KEY, kept
    outside the database (app/modules/ai/service.py), and never leaves the
    server: the API shows only key_hint. Replacing the key overwrites the
    row; removing it deletes the row, and the key with it."""

    __tablename__ = "ai_provider_configs"
    __table_args__ = (
        UniqueConstraint("user_id", "provider", name="uq_ai_provider_configs_user_id_provider"),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    # No index of its own: the unique constraint starts with user_id.
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    provider: Mapped[str] = mapped_column(String(PROVIDER_MAX))
    encrypted_api_key: Mapped[str] = mapped_column(Text)
    key_hint: Mapped[str] = mapped_column(String(KEY_HINT_LENGTH))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now()
    )
