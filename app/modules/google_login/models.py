from datetime import datetime

from sqlalchemy import DateTime, ForeignKey, String, func
from sqlalchemy.orm import Mapped, mapped_column

from app.core.database import Base
from app.modules.integrations.models import EMAIL_MAX

# Google's "sub" is at most 255 ASCII characters.
ACCOUNT_ID_MAX = 255


class GoogleLogin(Base):
    """A Google account that signs a user in (#209). Found by Google's
    stable account id ("sub"), not by the email: the address of a Google
    account can change, and another account can get the old one. One
    Google account per user and one user per Google account.

    Apart from the calendar's connection (integrations, #38): signing in
    keeps no token of Google's, and the calendar asks its own consent."""

    __tablename__ = "google_logins"

    user_id: Mapped[int] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), primary_key=True
    )
    account_id: Mapped[str] = mapped_column(String(ACCOUNT_ID_MAX), unique=True)
    # The address Google gave at the last sign-in, to show in Settings.
    email: Mapped[str | None] = mapped_column(String(EMAIL_MAX))
    linked_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
