from datetime import datetime

from sqlalchemy import DateTime, ForeignKey, String
from sqlalchemy.orm import Mapped, mapped_column

from app.core.database import Base
from app.core.security import JTI_LENGTH


class RevokedToken(Base):
    """An access token logged out on its device (#328), by its id (jti):
    get_current_user turns it away though its signature and version are
    fine. Kept until the token would have expired anyway; a logout deletes
    the rows past that moment. Logging out everywhere needs no rows: it
    raises users.token_version (#237)."""

    __tablename__ = "revoked_tokens"

    jti: Mapped[str] = mapped_column(String(JTI_LENGTH), primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"), index=True)
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), index=True)
