from datetime import datetime

from sqlalchemy import (
    BigInteger,
    CheckConstraint,
    DateTime,
    ForeignKey,
    Index,
    SmallInteger,
    String,
    func,
    text,
)
from sqlalchemy.orm import Mapped, mapped_column

from app.core.database import Base

# A Fernet text of a 32-character base32 secret is about 140 characters.
SECRET_MAX = 512


class TwoFactor(Base):
    """A user's authenticator app (#210, TOTP of RFC 6238): one per user.

    Made when the user starts setting it up in Settings, with enabled_at
    still None; enabled once the user types a code the app shows for the
    secret, which proves the app has it. Until then a password login does
    not ask for a code. The secret is encrypted with
    CREDENTIALS_ENCRYPTION_KEY: a copy of the database alone does not make
    codes."""

    __tablename__ = "two_factor"
    __table_args__ = (
        CheckConstraint("last_step >= 0", name="ck_two_factor_last_step"),
        CheckConstraint("failures >= 0", name="ck_two_factor_failures"),
    )

    user_id: Mapped[int] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), primary_key=True
    )
    secret: Mapped[str] = mapped_column(String(SECRET_MAX))
    # The token version the setup was started with: a setup started before
    # every session ended is not enabled (#313).
    token_version: Mapped[int] = mapped_column()
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    enabled_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), default=None)
    # The time step of the last code accepted: a code works once, and no
    # code of an earlier step works after it.
    last_step: Mapped[int | None] = mapped_column(BigInteger, default=None)
    # Wrong codes at the second step of a login since failures_since, over
    # every pending login of the user: kept in the database, so the limit
    # holds when Redis is down too.
    failures: Mapped[int] = mapped_column(default=0, server_default=text("0"))
    failures_since: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), default=None)


class BackupCode(Base):
    """A backup code of a user with an authenticator app (#210), for when
    the phone is lost: each works once and is deleted when used. Only its
    hash is kept; the user saw the code once, when it was made."""

    __tablename__ = "two_factor_backup_codes"
    __table_args__ = (Index("ix_two_factor_backup_codes_user_id", "user_id"),)

    id: Mapped[int] = mapped_column(primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    code_hash: Mapped[str] = mapped_column(String(64), unique=True)


class TwoFactorLogin(Base):
    """A login waiting for its second step (#210): the password was right
    and the user has an authenticator app. The browser holds a random token
    for it, and the table only its hash. Lives LOGIN_LIFETIME and takes
    ATTEMPTS_MAX codes; expired ones are deleted on the way."""

    __tablename__ = "two_factor_logins"
    __table_args__ = (
        CheckConstraint("attempts >= 0", name="ck_two_factor_logins_attempts"),
        Index("ix_two_factor_logins_expires_at", "expires_at"),
        Index("ix_two_factor_logins_user_id", "user_id"),
    )

    token_hash: Mapped[str] = mapped_column(String(64), primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    # The user's token version at the first step: a login started before
    # every session ended (a password change or reset) does not finish.
    token_version: Mapped[int] = mapped_column()
    attempts: Mapped[int] = mapped_column(default=0, server_default=text("0"))
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    # Whether the password began it: only then can Telegram confirm it
    # (#391). A login from the Mini App has Telegram as its first factor.
    by_password: Mapped[bool] = mapped_column(default=False, server_default=text("false"))


class TelegramLoginRequest(Base):
    """A message the bot was asked to send about a pending login (#391), at
    most one per login, and its answer. No foreign key to the login: the row
    outlives it by a day, for the limits on messages and so that the login
    page hears of a No, which deletes the login."""

    __tablename__ = "two_factor_telegram_requests"
    __table_args__ = (
        Index("ix_two_factor_telegram_requests_user_created", "user_id", "created_at"),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    login_hash: Mapped[str] = mapped_column(String(64), unique=True)
    # The Telegram it was sent to: only that one answers it.
    telegram_user_id: Mapped[int] = mapped_column(BigInteger)
    # The number the login page shows, for the user to tap in the message.
    number: Mapped[int] = mapped_column(SmallInteger)
    # None: no answer yet. False too when Telegram did not take the message.
    approved: Mapped[bool | None] = mapped_column(default=None)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
