from datetime import datetime
from decimal import Decimal

from sqlalchemy import (
    Boolean,
    CheckConstraint,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    Numeric,
    String,
    Text,
    UniqueConstraint,
    func,
)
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


MODEL_MAX = 128
COST_UNIT_MAX = 8
OUTCOME_MAX = 16


class AIUsage(Base):
    """One question to the assistant (#37): who asked, whose key answered,
    the model, the tokens of all its rounds and what they cost. No text of
    the question or the answer, by design.

    The row is written before the model is asked, with the cost reserved for
    a question (service.start_question), so a question still running counts
    against the limits; finished_at and outcome are set when it ends. Rows go
    with the account (CASCADE) and after AI_USAGE_RETENTION_DAYS."""

    __tablename__ = "ai_usage_log"
    __table_args__ = (
        CheckConstraint("input_tokens >= 0 AND output_tokens >= 0", name="ck_ai_usage_log_tokens"),
        CheckConstraint("estimated_cost >= 0", name="ck_ai_usage_log_cost"),
        # A user's questions of a day; the site's of a day, and old ones to delete.
        Index("ix_ai_usage_log_user_id_created_at", "user_id", "created_at"),
        Index("ix_ai_usage_log_created_at", "created_at"),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    finished_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    # The user's own key (they pay) or the server's (one budget for the site).
    own_key: Mapped[bool] = mapped_column(Boolean)
    provider: Mapped[str] = mapped_column(String(PROVIDER_MAX))
    model: Mapped[str] = mapped_column(String(MODEL_MAX))
    input_tokens: Mapped[int] = mapped_column(Integer, server_default="0")
    output_tokens: Mapped[int] = mapped_column(Integer, server_default="0")
    # An estimate from the tokens at the provider's price: Neurons for
    # Cloudflare, USD for Anthropic (cost_unit).
    estimated_cost: Mapped[Decimal] = mapped_column(Numeric(14, 6))
    cost_unit: Mapped[str] = mapped_column(String(COST_UNIT_MAX))
    # service.UsageOutcome; None while the question runs.
    outcome: Mapped[str | None] = mapped_column(String(OUTCOME_MAX))
