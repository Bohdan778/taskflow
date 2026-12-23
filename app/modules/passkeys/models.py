from datetime import datetime

from sqlalchemy import (
    BigInteger,
    CheckConstraint,
    DateTime,
    ForeignKey,
    Index,
    LargeBinary,
    String,
    func,
    text,
)
from sqlalchemy.dialects.postgresql import ARRAY
from sqlalchemy.orm import Mapped, mapped_column

from app.core.database import Base

NAME_MAX = 64
# WebAuthn: a credential id is at most 1023 bytes, a user handle 64.
CREDENTIAL_ID_MAX = 1023
USER_HANDLE_MAX = 64
# A COSE public key of the algorithms the server accepts is far shorter.
PUBLIC_KEY_MAX = 2048


class Passkey(Base):
    """A passkey that signs a user in (#211): a WebAuthn credential kept by
    the user's password manager or security key. The server keeps only its
    public key; the private one never leaves the device.

    Found at a login by the credential id the browser sends, and checked
    against the user handle, the id the browser gave the passkey for this
    user: the user's PasskeyUser handle, the same for all their passkeys, and
    random, so it tells nothing about the account."""

    __tablename__ = "passkeys"
    __table_args__ = (
        CheckConstraint(
            f"octet_length(credential_id) BETWEEN 1 AND {CREDENTIAL_ID_MAX}",
            name="ck_passkeys_credential_id_length",
        ),
        CheckConstraint(
            f"octet_length(user_handle) BETWEEN 1 AND {USER_HANDLE_MAX}",
            name="ck_passkeys_user_handle_length",
        ),
        CheckConstraint(
            f"octet_length(public_key) BETWEEN 1 AND {PUBLIC_KEY_MAX}",
            name="ck_passkeys_public_key_length",
        ),
        # The authenticator's signature counter is an unsigned 32-bit number.
        CheckConstraint("sign_count BETWEEN 0 AND 4294967295", name="ck_passkeys_sign_count_range"),
        CheckConstraint(
            f"char_length(name) BETWEEN 1 AND {NAME_MAX}", name="ck_passkeys_name_length"
        ),
        Index("ix_passkeys_user_id", "user_id"),
    )

    id: Mapped[int] = mapped_column(primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    credential_id: Mapped[bytes] = mapped_column(LargeBinary, unique=True)
    user_handle: Mapped[bytes] = mapped_column(LargeBinary)
    public_key: Mapped[bytes] = mapped_column(LargeBinary)
    sign_count: Mapped[int] = mapped_column(BigInteger)
    # How the browser reaches the passkey (internal, hybrid, usb...): a hint
    # for the browser when the user adds another, so it does not offer one
    # the account has already.
    transports: Mapped[list[str]] = mapped_column(
        ARRAY(String(32)), default=list, server_default=text("'{}'")
    )
    name: Mapped[str] = mapped_column(String(NAME_MAX))
    # Synced between the user's devices (a password manager), or kept on
    # one device or key.
    backed_up: Mapped[bool] = mapped_column(default=False, server_default=text("false"))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    last_used_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), default=None)


class PasskeyUser(Base):
    """The user handle of a user's passkeys (#211): random, made with the
    first passkey and kept for good, also when every passkey is removed. A
    password manager keeps one passkey per site and user handle: a passkey
    added again on the same device then replaces the one the server no
    longer knows, instead of leaving it among the suggestions."""

    __tablename__ = "passkey_users"
    __table_args__ = (
        CheckConstraint(
            f"octet_length(user_handle) BETWEEN 1 AND {USER_HANDLE_MAX}",
            name="ck_passkey_users_user_handle_length",
        ),
    )

    user_id: Mapped[int] = mapped_column(
        ForeignKey("users.id", ondelete="CASCADE"), primary_key=True
    )
    user_handle: Mapped[bytes] = mapped_column(LargeBinary, unique=True)


class PasskeyCeremony(Base):
    """A challenge the server gave the browser for one passkey ceremony:
    adding a passkey (register, for the user who asked) or signing in with
    one (login, for anyone). Used once: taken out of the table before the
    browser's answer is checked, so an answer cannot be sent twice. Lives
    CEREMONY_LIFETIME; expired ones are deleted on the way.

    The browser keeps the ceremony id, and the table only its hash."""

    __tablename__ = "passkey_ceremonies"
    __table_args__ = (
        CheckConstraint("purpose IN ('register', 'login')", name="ck_passkey_ceremonies_purpose"),
        CheckConstraint(
            "(purpose = 'register') = (user_id IS NOT NULL AND user_handle IS NOT NULL"
            " AND token_version IS NOT NULL)",
            name="ck_passkey_ceremonies_register_user",
        ),
        Index("ix_passkey_ceremonies_expires_at", "expires_at"),
    )

    id_hash: Mapped[str] = mapped_column(String(64), primary_key=True)
    purpose: Mapped[str] = mapped_column(String(16))
    challenge: Mapped[bytes] = mapped_column(LargeBinary)
    user_id: Mapped[int | None] = mapped_column(ForeignKey("users.id", ondelete="CASCADE"))
    # Of the passkey being added: the user's (PasskeyUser).
    user_handle: Mapped[bytes | None] = mapped_column(LargeBinary)
    # The token version the user asked with: a passkey must not be added
    # after every session ended (#313).
    token_version: Mapped[int | None] = mapped_column()
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
