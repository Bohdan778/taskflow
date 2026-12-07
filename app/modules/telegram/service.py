"""Linking a Telegram account to a user (#30).

Settings issues a one-time token (create_link_token), shown as the link
t.me/<bot>?start=<token>; Telegram sends it back to the bot as
/start <token>, and link_account ties the Telegram user to the token's user.

- A token works once and only until expires_at: link_account consumes it
  with one DELETE ... RETURNING, so of two /start with the same token (a
  double tap, a resend) only one finds it.
- Issuing a token deletes the user's earlier ones: only the newest link works.
- Only the token's SHA-256 is stored.
- A Telegram account links to one user. Linking it to another moves it
  (the owner's decision, 2026-12-07): the token proves the web account, the
  /start the Telegram one.

Times come from the database clock (#65)."""

import enum
import hashlib
import secrets
from dataclasses import dataclass
from datetime import datetime, timedelta

from sqlalchemy import delete, func, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.modules.telegram.models import TelegramAccount, TelegramLinkToken
from app.modules.users.models import User

# Advisory lock class id of a Telegram account being linked:
# pg_advisory_xact_lock(TELEGRAM_LINK_LOCK, hashtext(<telegram user id>)).
TELEGRAM_LINK_LOCK = 30
# 32 random bytes: 43 characters of A-Z a-z 0-9 _ -, within the 64 that
# Telegram passes on as a /start parameter.
_TOKEN_BYTES = 32


class LinkResult(enum.StrEnum):
    LINKED = "linked"
    MOVED = "moved"  # linked here, and unlinked from the user it had before
    INVALID = "invalid"  # no such token: wrong, used, replaced or expired


@dataclass(frozen=True)
class LinkOutcome:
    result: LinkResult
    # The email of the account linked to (None when INVALID): the bot names
    # it, so a link someone else sent cannot move a Telegram unnoticed.
    email: str | None = None


def _hash(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


async def create_link_token(session: AsyncSession, user_id: int) -> tuple[str, datetime]:
    """A new one-time token for the user and when it expires; the user's
    earlier tokens stop working. Does not commit."""
    await session.execute(delete(TelegramLinkToken).where(TelegramLinkToken.user_id == user_id))
    token = secrets.token_urlsafe(_TOKEN_BYTES)
    expires_at = await session.scalar(
        insert(TelegramLinkToken)
        .values(
            token_hash=_hash(token),
            user_id=user_id,
            expires_at=func.now() + timedelta(minutes=settings.TELEGRAM_LINK_TOKEN_TTL_MINUTES),
        )
        .returning(TelegramLinkToken.expires_at)
    )
    assert expires_at is not None
    return token, expires_at


async def link_account(
    session: AsyncSession,
    token: str,
    *,
    telegram_user_id: int,
    chat_id: int,
    username: str | None,
) -> LinkOutcome:
    """Link the Telegram user to the token's user, using the token up.
    Does not commit."""
    user_id = await session.scalar(
        delete(TelegramLinkToken)
        .where(
            TelegramLinkToken.token_hash == _hash(token), TelegramLinkToken.expires_at > func.now()
        )
        .returning(TelegramLinkToken.user_id)
    )
    if user_id is None:
        return LinkOutcome(LinkResult.INVALID)

    # Two users linking the same Telegram account at once: one after the
    # other, or both would pass the check below and one insert would fail on
    # the unique telegram_user_id.
    await session.execute(
        select(func.pg_advisory_xact_lock(TELEGRAM_LINK_LOCK, func.hashtext(str(telegram_user_id))))
    )
    moved_from = await session.scalar(
        delete(TelegramAccount)
        .where(
            TelegramAccount.telegram_user_id == telegram_user_id,
            TelegramAccount.user_id != user_id,
        )
        .returning(TelegramAccount.user_id)
    )
    values = {
        "telegram_user_id": telegram_user_id,
        "chat_id": chat_id,
        "username": username,
        "linked_at": func.now(),
    }
    await session.execute(
        insert(TelegramAccount)
        .values(user_id=user_id, **values)
        .on_conflict_do_update(index_elements=[TelegramAccount.user_id], set_=values)
    )
    email = await session.scalar(select(User.email).where(User.id == user_id))
    return LinkOutcome(LinkResult.MOVED if moved_from is not None else LinkResult.LINKED, email)


async def get_account(session: AsyncSession, user_id: int) -> TelegramAccount | None:
    return await session.get(TelegramAccount, user_id, populate_existing=True)


async def unlink(session: AsyncSession, user_id: int) -> None:
    """Forget the user's Telegram account, if any. Does not commit."""
    await session.execute(delete(TelegramAccount).where(TelegramAccount.user_id == user_id))
