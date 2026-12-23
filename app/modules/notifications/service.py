"""Notification delivery (#29). The database decides; the broker only carries ids.

    pending --dispatch_due--> queued --deliver: claim--> sending --> sent
       ^                                                    |
       +---- transient error, attempts < MAX_ATTEMPTS ------+--> failed

Every transition is one UPDATE guarded by the status it leaves, so of two
workers (or two copies of one broker message) only one wins it, and a
notification is sent at most once:
- a copy of a deliver message finds the row no longer queued and skips it;
- a queued row whose message the broker lost is queued again after
  QUEUED_TIMEOUT; the claim makes the extra message harmless;
- a row left in sending by a worker that died mid-send fails after
  SENDING_TIMEOUT: whether it went out is unknown, so it is not repeated;
- a row whose payload["expires_at"] has passed fails instead of being sent:
  a reminder retried past the deadline it warns of only misleads (#171).

Times come from the database clock (#65)."""

import asyncio
import enum
import logging
import re
from collections.abc import Awaitable, Callable
from datetime import datetime, timedelta
from typing import Any

from sqlalchemy import ColumnElement, DateTime, and_, case, cast, func, or_, select, update
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.modules.notifications.channels import NotWorthSending, TransientDeliveryError
from app.modules.notifications.models import Notification, NotificationStatus

logger = logging.getLogger(__name__)

MAX_ATTEMPTS = 5
RETRY_BASE = timedelta(minutes=1)  # then 2, 4, 8 minutes
# How long one send may take. Longer counts as a failure that is not
# retried: the message may have gone out.
SEND_TIMEOUT = timedelta(seconds=60)
# A queued row whose deliver message has not claimed it by then was lost
# by the broker (a Redis restart, a publish that failed after the commit).
QUEUED_TIMEOUT = timedelta(minutes=5)
# Longer than SEND_TIMEOUT: a row still in sending after it was left there
# by a worker that died.
SENDING_TIMEOUT = timedelta(minutes=5)
DISPATCH_BATCH = 100
_ERROR_MAX = 1000
_EXPIRED = "expired: its time passed before it could be sent"
_INTERRUPTED = "interrupted while sending: whether it went out is unknown, not resent"
# Telegram's flood control names the chat: a user's identifier (#359).
_CHAT_ID = re.compile(r"\bchat -?\d+")

Send = Callable[[Notification], Awaitable[None]]


class DeliveryOutcome(enum.StrEnum):
    SENT = "sent"
    RETRY = "retry"  # back to pending, tried again at next_attempt_at
    FAILED = "failed"
    SKIPPED = "skipped"  # not queued (already taken, sent, or deleted)


def retry_delay(attempts: int) -> timedelta:
    """The wait before the next attempt after `attempts` failed ones."""
    return RETRY_BASE * 2 ** (attempts - 1)


def _failed_with(reason: str) -> ColumnElement[str]:
    """last_error for a row the service fails itself (expired, interrupted):
    `reason`, then the earlier attempt's error if there was one, cut to
    _ERROR_MAX (#359, #364). A reminder that expired or was interrupted
    after Telegram was down reads differently from one that failed once."""
    return case(
        (Notification.last_error.is_(None), reason),
        else_=func.left(reason + "; last error: " + Notification.last_error, _ERROR_MAX),
    )


def _check_expires_at(value: Any) -> None:
    try:
        aware = datetime.fromisoformat(value).tzinfo is not None
    except (TypeError, ValueError):
        aware = False
    if not aware:
        raise ValueError("payload expires_at must be an ISO 8601 time with an offset")


async def create_notification(
    session: AsyncSession,
    *,
    user_id: int,
    type: str,
    dedup_key: str,
    scheduled_at: datetime,
    payload: dict[str, Any] | None = None,
) -> Notification:
    """Store a notification due at scheduled_at, or return the user's
    existing one with the same dedup_key unchanged. Does not commit.
    Raises ValueError for a naive scheduled_at, or a payload["expires_at"]
    that is not an ISO 8601 time with an offset (deliver casts it in SQL)."""
    if scheduled_at.tzinfo is None:
        raise ValueError("scheduled_at must be timezone-aware")
    if payload is not None and "expires_at" in payload:
        _check_expires_at(payload["expires_at"])
    inserted = await session.scalar(
        insert(Notification)
        .values(
            user_id=user_id,
            type=type,
            dedup_key=dedup_key,
            scheduled_at=scheduled_at,
            next_attempt_at=scheduled_at,
            payload=payload or {},
        )
        .on_conflict_do_nothing(constraint="uq_notifications_user_id_dedup_key")
        .returning(Notification.id)
    )
    query = select(Notification).execution_options(populate_existing=True)
    if inserted is not None:
        query = query.where(Notification.id == inserted)
    else:
        query = query.where(Notification.user_id == user_id, Notification.dedup_key == dedup_key)
    return (await session.scalars(query)).one()


async def dispatch_due(session: AsyncSession, limit: int = DISPATCH_BATCH) -> list[int]:
    """Mark up to `limit` due pending rows, and queued rows the broker lost,
    as queued, and return their ids to enqueue. Rows another dispatcher has
    locked are skipped. Does not commit: commit before enqueueing, or a
    worker may look for the row before it is queued."""
    now = func.now()
    picked = (
        select(Notification.id)
        .where(
            or_(
                and_(
                    Notification.status == NotificationStatus.PENDING,
                    Notification.next_attempt_at <= now,
                ),
                and_(
                    Notification.status == NotificationStatus.QUEUED,
                    Notification.updated_at < now - QUEUED_TIMEOUT,
                ),
            )
        )
        .order_by(Notification.next_attempt_at)
        .limit(limit)
        .with_for_update(skip_locked=True)
        .cte("picked")
    )
    ids = await session.scalars(
        update(Notification)
        .where(Notification.id.in_(select(picked.c.id)))
        .values(status=NotificationStatus.QUEUED, updated_at=now)
        .returning(Notification.id)
        .execution_options(synchronize_session=False)
    )
    return sorted(ids)


async def fail_interrupted(session: AsyncSession) -> int:
    """Fail rows left in sending by a worker that died mid-send; returns how
    many. Does not commit."""
    result = await session.execute(
        update(Notification)
        .where(
            Notification.status == NotificationStatus.SENDING,
            Notification.updated_at < func.now() - SENDING_TIMEOUT,
        )
        .values(
            status=NotificationStatus.FAILED,
            updated_at=func.now(),
            last_error=_failed_with(_INTERRUPTED),
        )
        .execution_options(synchronize_session=False)
    )
    return result.rowcount  # type: ignore[attr-defined]  # CursorResult of an UPDATE


async def deliver(session: AsyncSession, notification_id: int, send: Send) -> DeliveryOutcome:
    """Claim the queued notification, send it and record the result.
    Commits the claim before sending, so a concurrent deliver of the same
    id skips it, and the result after. A notification past its
    payload["expires_at"] fails unsent."""
    expired = await session.scalar(
        update(Notification)
        .where(
            Notification.id == notification_id,
            Notification.status == NotificationStatus.QUEUED,
            cast(Notification.payload["expires_at"].astext, DateTime(timezone=True)) <= func.now(),
        )
        .values(
            status=NotificationStatus.FAILED,
            updated_at=func.now(),
            last_error=_failed_with(_EXPIRED),
        )
        .returning(Notification.id)
        .execution_options(synchronize_session=False)
    )
    if expired is not None:
        await session.commit()
        # The id only: the payload is the user's content.
        logger.info("notification %s expired before it could be sent", notification_id)
        return DeliveryOutcome.FAILED

    claimed = await session.scalar(
        update(Notification)
        .where(
            Notification.id == notification_id,
            Notification.status == NotificationStatus.QUEUED,
        )
        .values(
            status=NotificationStatus.SENDING,
            attempts=Notification.attempts + 1,
            updated_at=func.now(),
        )
        .returning(Notification)
        .execution_options(populate_existing=True)
    )
    if claimed is None:
        await session.rollback()
        return DeliveryOutcome.SKIPPED
    session.expunge(claimed)  # keep its loaded values past the commit
    await session.commit()

    try:
        await asyncio.wait_for(send(claimed), SEND_TIMEOUT.total_seconds())
    except TransientDeliveryError as e:
        outcome = await _record_failure(session, claimed, e, retry=True)
    except NotWorthSending as e:
        logger.info("notification %s not sent: %s", notification_id, type(e).__name__)
        outcome = await _record_failure(session, claimed, e, retry=False)
    except Exception as e:
        logger.exception("notification %s failed", notification_id)
        outcome = await _record_failure(session, claimed, e, retry=False)
    else:
        await session.execute(
            update(Notification)
            .where(
                Notification.id == notification_id,
                # failed too: a send that outlived SENDING_TIMEOUT was given
                # up on by fail_interrupted, but it went out. Nothing sends a
                # failed row again, so this only corrects the record.
                Notification.status.in_([NotificationStatus.SENDING, NotificationStatus.FAILED]),
            )
            .values(
                status=NotificationStatus.SENT,
                sent_at=func.now(),
                updated_at=func.now(),
                last_error=None,
            )
            .execution_options(synchronize_session=False)
        )
        outcome = DeliveryOutcome.SENT
    await session.commit()
    return outcome


async def _record_failure(
    session: AsyncSession, notification: Notification, error: Exception, *, retry: bool
) -> DeliveryOutcome:
    retry = retry and notification.attempts < MAX_ATTEMPTS
    values: dict[str, Any] = {
        "updated_at": func.now(),
        "last_error": f"{type(error).__name__}: {error}"[:_ERROR_MAX],
    }
    if retry:
        delay = retry_delay(notification.attempts)
        if isinstance(error, TransientDeliveryError) and error.retry_after is not None:
            delay = max(delay, error.retry_after)
        values["status"] = NotificationStatus.PENDING
        values["next_attempt_at"] = func.now() + delay
        then = f"retry in {int(delay.total_seconds())}s"
    else:
        values["status"] = NotificationStatus.FAILED
        then = "giving up"
    if isinstance(error, TransientDeliveryError):
        # The error's first line only, without the chat id (#359): no payload,
        # which is the user's content, and no traceback, whose cause may hold
        # the bot token in its URL. The full text is in last_error.
        logger.warning(
            "notification %s attempt %s failed (%s), %s",
            notification.id,
            notification.attempts,
            _CHAT_ID.sub("chat <id>", values["last_error"].splitlines()[0]),
            then,
        )
    await session.execute(
        update(Notification)
        .where(
            Notification.id == notification.id,
            Notification.status == NotificationStatus.SENDING,
        )
        .values(**values)
        .execution_options(synchronize_session=False)
    )
    return DeliveryOutcome.RETRY if retry else DeliveryOutcome.FAILED
