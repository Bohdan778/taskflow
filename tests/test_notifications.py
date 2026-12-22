"""Notification delivery (#29): idempotent creation, dispatch, retries, no duplicates.

The worker (app/worker.py) only moves ids through the broker; everything
that decides whether a notification is sent happens here, in the database.
Time moves by rewriting timestamps relative to the database clock."""

import asyncio
import logging
from datetime import UTC, datetime, timedelta

import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import async_sessionmaker

from app.modules.notifications import channels, service
from app.modules.notifications.channels import TransientDeliveryError
from app.modules.notifications.models import Notification, NotificationStatus
from app.modules.notifications.service import DeliveryOutcome

PAST = datetime(2020, 1, 1, tzinfo=UTC)
FUTURE = datetime(2100, 1, 1, tzinfo=UTC)


@pytest.fixture
def sessions(db_engine):
    return async_sessionmaker(db_engine, expire_on_commit=False)


class Recorder:
    """A channel that records what it sent, or raises `error`."""

    def __init__(self, error: Exception | None = None, delay: float = 0):
        self.sent: list[int] = []
        self.error = error
        self.delay = delay

    async def __call__(self, notification: Notification) -> None:
        await asyncio.sleep(self.delay)
        if self.error is not None:
            raise self.error
        self.sent.append(notification.id)


async def _create(
    sessions, user_id: int, key: str = "k", when: datetime = PAST, payload: dict | None = None
) -> int:
    async with sessions() as s:
        n = await service.create_notification(
            s,
            user_id=user_id,
            type="test",
            dedup_key=key,
            scheduled_at=when,
            payload=payload if payload is not None else {"n": 1},
        )
        await s.commit()
        return n.id


async def _dispatch(sessions) -> list[int]:
    async with sessions() as s:
        ids = await service.dispatch_due(s)
        await s.commit()
        return ids


async def _row(sessions, notification_id: int) -> Notification:
    async with sessions() as s:
        row = await s.get(Notification, notification_id)
        assert row is not None
        return row


async def _sql(sessions, query: str, **params):
    async with sessions() as s:
        result = await s.execute(text(query), params)
        await s.commit()
        return result


async def _age(sessions, notification_id: int, column: str, by: timedelta) -> None:
    await _sql(
        sessions,
        f"UPDATE notifications SET {column} = now() - CAST(:by AS interval) WHERE id = :id",
        by=by,
        id=notification_id,
    )


async def test_creating_the_same_notification_twice_stores_it_once(sessions, user, other_user):
    first = await _create(sessions, user["id"], key="task_due:1")
    async with sessions() as s:
        again = await service.create_notification(
            s,
            user_id=user["id"],
            type="test",
            dedup_key="task_due:1",
            scheduled_at=FUTURE,
            payload={"n": 2},
        )
        await s.commit()
    assert again.id == first
    assert again.payload == {"n": 1}  # the stored row, untouched
    assert again.scheduled_at == PAST

    # The key is per user: another user's notification is another row.
    assert await _create(sessions, other_user["id"], key="task_due:1") != first
    count = await _sql(sessions, "SELECT count(*) FROM notifications")
    assert count.scalar_one() == 2


async def test_creating_with_a_naive_datetime_is_refused(sessions, user):
    async with sessions() as s:
        with pytest.raises(ValueError):
            await service.create_notification(
                s, user_id=user["id"], type="test", dedup_key="k", scheduled_at=datetime(2020, 1, 1)
            )


# deliver casts it to timestamptz: a bad one would fail every delivery of the
# row, which would then stay queued forever.
@pytest.mark.parametrize("expires_at", ["soon", 1700000000, "2026-12-09T10:00:00", None])
async def test_creating_with_a_bad_expires_at_is_refused(sessions, user, expires_at):
    async with sessions() as s:
        with pytest.raises(ValueError, match="expires_at"):
            await service.create_notification(
                s,
                user_id=user["id"],
                type="test",
                dedup_key="k",
                scheduled_at=PAST,
                payload={"expires_at": expires_at},
            )
        assert (await s.execute(text("SELECT count(*) FROM notifications"))).scalar_one() == 0


async def test_dispatch_queues_due_notifications_once(sessions, user):
    due = await _create(sessions, user["id"], key="due")
    later = await _create(sessions, user["id"], key="later", when=FUTURE)

    assert await _dispatch(sessions) == [due]
    assert (await _row(sessions, due)).status == NotificationStatus.QUEUED
    assert (await _row(sessions, later)).status == NotificationStatus.PENDING
    assert await _dispatch(sessions) == []


async def test_two_dispatchers_at_once_queue_each_notification_once(sessions, user):
    ids = {await _create(sessions, user["id"], key=f"k{i}") for i in range(4)}
    async with sessions() as a, sessions() as b:
        first = await service.dispatch_due(a, limit=2)
        # a holds its rows locked: b skips them and takes the rest.
        second = await service.dispatch_due(b)
        await a.commit()
        await b.commit()
    assert len(first) == 2
    assert set(first).isdisjoint(second)
    assert set(first) | set(second) == ids


async def test_a_notification_enqueued_twice_is_sent_once(sessions, user):
    nid = await _create(sessions, user["id"])
    await _dispatch(sessions)
    channel = Recorder()

    async with sessions() as s:
        assert await service.deliver(s, nid, channel) == DeliveryOutcome.SENT
    async with sessions() as s:
        assert await service.deliver(s, nid, channel) == DeliveryOutcome.SKIPPED

    assert channel.sent == [nid]
    row = await _row(sessions, nid)
    assert row.status == NotificationStatus.SENT
    assert row.sent_at is not None
    assert row.attempts == 1


async def test_two_workers_delivering_at_once_send_once(sessions, user):
    nid = await _create(sessions, user["id"])
    await _dispatch(sessions)
    channel = Recorder(delay=0.2)

    async def deliver() -> DeliveryOutcome:
        async with sessions() as s:
            return await service.deliver(s, nid, channel)

    outcomes = await asyncio.gather(deliver(), deliver())
    assert sorted(outcomes) == sorted([DeliveryOutcome.SENT, DeliveryOutcome.SKIPPED])
    assert channel.sent == [nid]


async def test_a_notification_that_is_not_queued_is_not_sent(sessions, user):
    nid = await _create(sessions, user["id"])  # pending: the dispatcher has not queued it
    channel = Recorder()
    async with sessions() as s:
        assert await service.deliver(s, nid, channel) == DeliveryOutcome.SKIPPED
    assert channel.sent == []


async def test_a_transient_failure_is_retried_later_with_backoff(sessions, user):
    nid = await _create(sessions, user["id"])
    await _dispatch(sessions)

    async with sessions() as s:
        outcome = await service.deliver(s, nid, Recorder(TransientDeliveryError("429")))
    assert outcome == DeliveryOutcome.RETRY
    row = await _row(sessions, nid)
    assert row.status == NotificationStatus.PENDING
    assert row.attempts == 1
    assert row.last_error is not None and "429" in row.last_error
    delay = (await _sql(sessions, "SELECT next_attempt_at - now() FROM notifications")).scalar_one()
    assert timedelta(seconds=50) < delay <= service.retry_delay(1)
    assert await _dispatch(sessions) == []  # not due yet

    # Once due, it is sent, and the error of the failed attempt is cleared.
    await _age(sessions, nid, "next_attempt_at", timedelta(seconds=1))
    assert await _dispatch(sessions) == [nid]
    async with sessions() as s:
        assert await service.deliver(s, nid, Recorder()) == DeliveryOutcome.SENT
    row = await _row(sessions, nid)
    assert (row.status, row.attempts, row.last_error) == (NotificationStatus.SENT, 2, None)


async def _next_attempt_in(sessions) -> timedelta:
    return (await _sql(sessions, "SELECT next_attempt_at - now() FROM notifications")).scalar_one()


async def test_a_transient_failure_waits_at_least_retry_after(sessions, user):
    nid = await _create(sessions, user["id"])
    await _dispatch(sessions)

    error = TransientDeliveryError("429", retry_after=timedelta(minutes=10))
    async with sessions() as s:
        assert await service.deliver(s, nid, Recorder(error)) == DeliveryOutcome.RETRY
    assert timedelta(minutes=9) < await _next_attempt_in(sessions) <= timedelta(minutes=10)


async def test_a_short_retry_after_keeps_the_backoff(sessions, user):
    nid = await _create(sessions, user["id"])
    await _dispatch(sessions)

    error = TransientDeliveryError("429", retry_after=timedelta(seconds=5))
    async with sessions() as s:
        assert await service.deliver(s, nid, Recorder(error)) == DeliveryOutcome.RETRY
    delay = await _next_attempt_in(sessions)
    assert timedelta(seconds=50) < delay <= service.retry_delay(1)


async def test_an_expired_notification_fails_without_sending(sessions, user):
    nid = await _create(sessions, user["id"], payload={"expires_at": PAST.isoformat()})
    await _dispatch(sessions)

    channel = Recorder()
    async with sessions() as s:
        assert await service.deliver(s, nid, channel) == DeliveryOutcome.FAILED
    assert channel.sent == []
    row = await _row(sessions, nid)
    assert row.status == NotificationStatus.FAILED
    # With no earlier failure, the reason is the expiry alone (#359).
    assert row.last_error == "expired: its time passed before it could be sent"


async def test_an_expired_notification_is_logged_without_its_payload(sessions, user, caplog):
    payload = {"expires_at": PAST.isoformat(), "text": "Secret plan"}
    nid = await _create(sessions, user["id"], payload=payload)
    await _dispatch(sessions)

    with caplog.at_level(logging.INFO, logger="app.modules.notifications.service"):
        async with sessions() as s:
            await service.deliver(s, nid, Recorder())
    assert f"notification {nid} expired" in caplog.text
    assert "Secret plan" not in caplog.text


async def test_a_retry_that_comes_after_expiry_is_not_sent(sessions, user):
    expires = datetime.now(UTC) + timedelta(minutes=30)
    nid = await _create(sessions, user["id"], payload={"expires_at": expires.isoformat()})
    await _dispatch(sessions)
    async with sessions() as s:
        outcome = await service.deliver(s, nid, Recorder(TransientDeliveryError("429")))
    assert outcome == DeliveryOutcome.RETRY

    # The target passes while it waits for the next attempt.
    await _sql(
        sessions,
        "UPDATE notifications SET payload = jsonb_set(payload, '{expires_at}', "
        "to_jsonb(CAST(now() - interval '1 second' AS text))), next_attempt_at = now()",
    )
    assert await _dispatch(sessions) == [nid]
    channel = Recorder()
    async with sessions() as s:
        assert await service.deliver(s, nid, channel) == DeliveryOutcome.FAILED
    assert channel.sent == []
    assert (await _row(sessions, nid)).status == NotificationStatus.FAILED


async def test_an_expiry_after_a_failed_attempt_keeps_why_it_failed(sessions, user):
    """#359: a reminder that missed its time because Telegram was down must
    not read the same as one nobody got to: the attempt's error stays."""
    expires = datetime.now(UTC) + timedelta(minutes=30)
    nid = await _create(sessions, user["id"], payload={"expires_at": expires.isoformat()})
    await _dispatch(sessions)
    async with sessions() as s:
        await service.deliver(s, nid, Recorder(TransientDeliveryError("connection refused")))
    await _sql(
        sessions,
        "UPDATE notifications SET payload = jsonb_set(payload, '{expires_at}', "
        "to_jsonb(CAST(now() - interval '1 second' AS text))), next_attempt_at = now()",
    )
    await _dispatch(sessions)
    async with sessions() as s:
        assert await service.deliver(s, nid, Recorder()) == DeliveryOutcome.FAILED

    last_error = (await _row(sessions, nid)).last_error
    assert last_error is not None and last_error.startswith("expired")
    assert "TransientDeliveryError: connection refused" in last_error


async def test_an_expiry_keeps_a_long_earlier_error_within_the_limit(sessions, user):
    nid = await _create(sessions, user["id"], payload={"expires_at": PAST.isoformat()})
    await _dispatch(sessions)
    await _sql(sessions, "UPDATE notifications SET last_error = repeat('x', 1000)")
    async with sessions() as s:
        assert await service.deliver(s, nid, Recorder()) == DeliveryOutcome.FAILED
    last_error = (await _row(sessions, nid)).last_error
    assert last_error is not None and len(last_error) == service._ERROR_MAX
    # The expiry comes first, the earlier error after it, cut at its tail.
    assert last_error.startswith(service._EXPIRED + "; last error: xxx")
    assert last_error.endswith("x")


async def test_a_transient_failure_is_logged_without_payload_or_cause(sessions, user, caplog):
    nid = await _create(sessions, user["id"], payload={"text": "Secret plan"})
    await _dispatch(sessions)
    error = TransientDeliveryError("connection refused")
    # The channel's own error, which may carry the bot token in its URL.
    error.__cause__ = RuntimeError("https://api.telegram.org/bot123:TOKEN/sendMessage")

    with caplog.at_level(logging.INFO, logger="app.modules.notifications.service"):
        async with sessions() as s:
            assert await service.deliver(s, nid, Recorder(error)) == DeliveryOutcome.RETRY
    [record] = [r for r in caplog.records if r.levelno == logging.WARNING]
    message = record.getMessage()
    assert f"notification {nid}" in message and "attempt 1" in message
    assert "TransientDeliveryError: connection refused" in message
    assert "retry in 60s" in message
    assert record.exc_info is None
    assert "Secret plan" not in caplog.text and "TOKEN" not in caplog.text


async def test_a_flood_control_warning_has_one_line_and_no_chat_id(sessions, user, caplog):
    nid = await _create(sessions, user["id"])
    await _dispatch(sessions)
    # str(TelegramRetryAfter), which the Telegram channel passes on.
    error = TransientDeliveryError(
        "Telegram server says - Flood control exceeded on method 'SendMessage' in chat "
        "987654321. Retry in 5 seconds.\nOriginal description: Too Many Requests",
        retry_after=timedelta(seconds=5),
    )
    with caplog.at_level(logging.WARNING, logger="app.modules.notifications.service"):
        async with sessions() as s:
            await service.deliver(s, nid, Recorder(error))
    [record] = caplog.records
    message = record.getMessage()
    assert "Flood control exceeded" in message and "in chat <id>" in message
    assert "987654321" not in message and "\n" not in message
    # The full text stays in the table, where it was before (#359).
    assert "987654321" in ((await _row(sessions, nid)).last_error or "")


async def test_a_notification_before_its_expiry_is_sent(sessions, user):
    nid = await _create(sessions, user["id"], payload={"expires_at": FUTURE.isoformat()})
    await _dispatch(sessions)
    async with sessions() as s:
        assert await service.deliver(s, nid, Recorder()) == DeliveryOutcome.SENT


def test_retry_delay_doubles_from_one_minute():
    assert [service.retry_delay(a) for a in range(1, 5)] == [
        timedelta(minutes=m) for m in (1, 2, 4, 8)
    ]


async def test_delivery_gives_up_after_max_attempts(sessions, user, caplog):
    nid = await _create(sessions, user["id"])
    channel = Recorder(TransientDeliveryError("down"))
    outcomes = []
    for _ in range(service.MAX_ATTEMPTS):
        await _age(sessions, nid, "next_attempt_at", timedelta(seconds=1))
        assert await _dispatch(sessions) == [nid]
        caplog.clear()
        with caplog.at_level(logging.WARNING, logger="app.modules.notifications.service"):
            async with sessions() as s:
                outcomes.append(await service.deliver(s, nid, channel))

    # The last attempt's warning says nothing more will be tried (#359).
    assert f"attempt {service.MAX_ATTEMPTS} failed" in caplog.text
    assert "giving up" in caplog.text and "retry in" not in caplog.text

    assert outcomes == [DeliveryOutcome.RETRY] * (service.MAX_ATTEMPTS - 1) + [
        DeliveryOutcome.FAILED
    ]
    row = await _row(sessions, nid)
    assert (row.status, row.attempts) == (NotificationStatus.FAILED, service.MAX_ATTEMPTS)
    await _age(sessions, nid, "next_attempt_at", timedelta(days=1))
    assert await _dispatch(sessions) == []


async def test_any_other_error_fails_at_once(sessions, user):
    nid = await _create(sessions, user["id"])
    await _dispatch(sessions)
    async with sessions() as s:
        outcome = await service.deliver(s, nid, Recorder(KeyError("chat_id")))
    assert outcome == DeliveryOutcome.FAILED
    row = await _row(sessions, nid)
    assert (row.status, row.attempts) == (NotificationStatus.FAILED, 1)
    assert row.last_error is not None and "chat_id" in row.last_error


async def test_a_queued_notification_the_broker_lost_is_queued_again(sessions, user):
    nid = await _create(sessions, user["id"])
    assert await _dispatch(sessions) == [nid]
    await _age(sessions, nid, "updated_at", service.QUEUED_TIMEOUT - timedelta(seconds=30))
    assert await _dispatch(sessions) == []  # its message may still be on its way

    await _age(sessions, nid, "updated_at", service.QUEUED_TIMEOUT + timedelta(seconds=1))
    assert await _dispatch(sessions) == [nid]
    channel = Recorder()
    async with sessions() as s:
        assert await service.deliver(s, nid, channel) == DeliveryOutcome.SENT
    assert channel.sent == [nid]


async def test_a_send_interrupted_by_a_dead_worker_is_not_repeated(sessions, user):
    nid = await _create(sessions, user["id"])
    await _dispatch(sessions)
    # The worker claimed it and died before recording the result: whether the
    # message went out is unknown, so it is not sent again.
    await _sql(sessions, "UPDATE notifications SET status = 'sending', attempts = 1")
    async with sessions() as s:
        assert await service.fail_interrupted(s) == 0  # may still be sending
        await s.commit()

    await _age(sessions, nid, "updated_at", service.SENDING_TIMEOUT + timedelta(seconds=1))
    async with sessions() as s:
        assert await service.fail_interrupted(s) == 1
        await s.commit()
    row = await _row(sessions, nid)
    assert row.status == NotificationStatus.FAILED
    assert row.last_error is not None and "interrupted" in row.last_error
    assert await _dispatch(sessions) == []


async def _interrupt(sessions, notification_id: int) -> None:
    """The worker claimed it and died mid-send; the dispatcher gives up on it."""
    await _sql(
        sessions,
        "UPDATE notifications SET status = 'sending', attempts = attempts + 1 WHERE id = :id",
        id=notification_id,
    )
    await _age(
        sessions, notification_id, "updated_at", service.SENDING_TIMEOUT + timedelta(seconds=1)
    )
    async with sessions() as s:
        assert await service.fail_interrupted(s) == 1
        await s.commit()


async def test_an_interrupted_retry_keeps_why_the_earlier_attempt_failed(sessions, user):
    """#364: a retry after Telegram was down, interrupted by a dead worker,
    must still say Telegram was down."""
    nid = await _create(sessions, user["id"])
    await _dispatch(sessions)
    async with sessions() as s:
        outcome = await service.deliver(
            s, nid, Recorder(TransientDeliveryError("connection refused"))
        )
    assert outcome == DeliveryOutcome.RETRY
    await _age(sessions, nid, "next_attempt_at", timedelta(seconds=1))
    assert await _dispatch(sessions) == [nid]

    await _interrupt(sessions, nid)

    row = await _row(sessions, nid)
    assert (row.status, row.attempts) == (NotificationStatus.FAILED, 2)
    assert row.last_error is not None and row.last_error.startswith("interrupted while sending")
    assert "TransientDeliveryError: connection refused" in row.last_error


async def test_an_interrupted_first_attempt_says_only_that_it_was_interrupted(sessions, user):
    nid = await _create(sessions, user["id"])
    await _dispatch(sessions)

    await _interrupt(sessions, nid)

    assert (await _row(sessions, nid)).last_error == (
        "interrupted while sending: whether it went out is unknown, not resent"
    )


async def test_an_interruption_keeps_a_long_earlier_error_within_the_limit(sessions, user):
    nid = await _create(sessions, user["id"])
    await _dispatch(sessions)
    await _sql(
        sessions, "UPDATE notifications SET last_error = repeat('x', 1000) WHERE id = :id", id=nid
    )

    await _interrupt(sessions, nid)

    last_error = (await _row(sessions, nid)).last_error
    assert last_error is not None and len(last_error) == 1000
    assert last_error.startswith(
        "interrupted while sending: whether it went out is unknown, not resent; last error: xxx"
    )
    assert last_error.endswith("x")


async def test_a_send_that_outlived_the_sending_timeout_is_still_recorded_as_sent(sessions, user):
    nid = await _create(sessions, user["id"])
    await _dispatch(sessions)

    async def slow_send(notification: Notification) -> None:
        # While it sends, the dispatcher gives up on it as interrupted.
        await _sql(sessions, "UPDATE notifications SET status = 'failed'")

    async with sessions() as s:
        assert await service.deliver(s, nid, slow_send) == DeliveryOutcome.SENT
    row = await _row(sessions, nid)
    assert row.status == NotificationStatus.SENT  # it went out: the record says so
    assert row.sent_at is not None


async def test_a_send_that_times_out_fails_and_is_not_retried(sessions, user, monkeypatch):
    monkeypatch.setattr(service, "SEND_TIMEOUT", timedelta(milliseconds=50))
    nid = await _create(sessions, user["id"])
    await _dispatch(sessions)

    async with sessions() as s:
        outcome = await service.deliver(s, nid, Recorder(delay=1))
    assert outcome == DeliveryOutcome.FAILED  # it may have gone out
    row = await _row(sessions, nid)
    assert (row.status, row.attempts) == (NotificationStatus.FAILED, 1)
    assert row.last_error is not None and "TimeoutError" in row.last_error
    await _age(sessions, nid, "next_attempt_at", timedelta(days=1))
    assert await _dispatch(sessions) == []


async def test_the_log_channel_does_not_log_the_payload(sessions, user, caplog):
    async with sessions() as s:
        n = await service.create_notification(
            s,
            user_id=user["id"],
            type="task_due",
            dedup_key="k",
            scheduled_at=PAST,
            payload={"title": "Visit the doctor"},
        )
        await s.commit()
    caplog.set_level(logging.INFO, logger=channels.__name__)

    await channels.send(n)

    assert f"notification {n.id}" in caplog.text and "task_due" in caplog.text
    assert "doctor" not in caplog.text  # user content stays in the table


async def test_a_notification_of_a_deleted_user_is_skipped(sessions, user):
    nid = await _create(sessions, user["id"])
    await _dispatch(sessions)
    await _sql(sessions, "DELETE FROM users WHERE id = :id", id=user["id"])
    channel = Recorder()
    async with sessions() as s:
        assert await service.deliver(s, nid, channel) == DeliveryOutcome.SKIPPED
    assert channel.sent == []
