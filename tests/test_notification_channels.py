"""The Telegram channel (#32): a notification goes to the chat of the Telegram
account linked to its user, at the time it is sent."""

from datetime import UTC, datetime, timedelta

import pytest
from aiogram import Bot
from aiogram.exceptions import TelegramForbiddenError, TelegramNetworkError, TelegramRetryAfter
from aiogram.methods import SendMessage
from aiohttp import ClientConnectorError, ServerDisconnectedError
from aiohttp.client_reqrep import ConnectionKey
from sqlalchemy import text
from sqlalchemy.ext.asyncio import async_sessionmaker

from app.modules.notifications import channels, service
from app.modules.notifications.models import Notification, NotificationStatus
from app.modules.notifications.service import DeliveryOutcome
from app.modules.telegram.models import TelegramAccount
from tests.telegram_fake import FakeTelegram

CHAT_ID = 5550001


@pytest.fixture
def sessions(db_engine):
    return async_sessionmaker(db_engine, expire_on_commit=False)


class FailingTelegram(FakeTelegram):
    """Refuses every sendMessage with `error(method)`."""

    def __init__(self, error):
        super().__init__()
        self.error = error

    async def make_request(self, bot, method, timeout=None):  # type: ignore[no-untyped-def]
        if isinstance(method, SendMessage):
            self.calls.append(method)
            raise self.error(method)
        return await super().make_request(bot, method, timeout)


async def _link(sessions, user_id: int) -> None:
    async with sessions() as s:
        s.add(TelegramAccount(user_id=user_id, telegram_user_id=777, chat_id=CHAT_ID))
        await s.commit()


async def _queued(sessions, user_id: int, payload: dict) -> int:
    async with sessions() as s:
        n = await service.create_notification(
            s,
            user_id=user_id,
            type="task_due",
            dedup_key="k",
            scheduled_at=datetime(2020, 1, 1, tzinfo=UTC),
            payload=payload,
        )
        await s.commit()
        await service.dispatch_due(s)
        await s.commit()
        return n.id


async def _deliver(sessions, nid: int, telegram: FakeTelegram) -> DeliveryOutcome:
    send = channels.telegram_channel(sessions, Bot(token="42:test-token", session=telegram))
    async with sessions() as s:
        return await service.deliver(s, nid, send)


async def _row(sessions, nid: int) -> Notification:
    async with sessions() as s:
        row = await s.get(Notification, nid)
        assert row is not None
        return row


async def test_sends_payload_text_to_linked_chat(sessions, user):
    await _link(sessions, user["id"])
    nid = await _queued(sessions, user["id"], {"text": "Reminder: #1 Report is due at 18:00"})
    telegram = FakeTelegram()

    assert await _deliver(sessions, nid, telegram) == DeliveryOutcome.SENT
    sent = telegram.sent()
    assert [(m.chat_id, m.text) for m in sent] == [(CHAT_ID, "Reminder: #1 Report is due at 18:00")]
    assert (await _row(sessions, nid)).status == NotificationStatus.SENT


async def test_channel_sends_html_when_the_payload_says_so(sessions, user):
    await _link(sessions, user["id"])
    nid = await _queued(sessions, user["id"], {"text": "⏰ <b>Report</b>", "parse_mode": "HTML"})
    telegram = FakeTelegram()

    assert await _deliver(sessions, nid, telegram) == DeliveryOutcome.SENT
    [message] = telegram.sent()
    assert (message.text, message.parse_mode) == ("⏰ <b>Report</b>", "HTML")


async def test_channel_sends_old_payload_as_plain_text(sessions, user):
    """A reminder stored before #200 has no parse_mode: plain text, so a <
    in its title is shown, not taken for a tag."""
    await _link(sessions, user["id"])
    nid = await _queued(sessions, user["id"], {"text": "Reminder: #1 <Report> is due at 18:00"})
    telegram = FakeTelegram()

    assert await _deliver(sessions, nid, telegram) == DeliveryOutcome.SENT
    [message] = telegram.sent()
    assert message.parse_mode is None


async def test_unlinked_recipient_fails_without_retry(sessions, user):
    nid = await _queued(sessions, user["id"], {"text": "hello"})
    telegram = FakeTelegram()

    assert await _deliver(sessions, nid, telegram) == DeliveryOutcome.FAILED
    assert telegram.sent() == []
    row = await _row(sessions, nid)
    assert row.status == NotificationStatus.FAILED
    assert row.last_error is not None and row.last_error.startswith("RecipientNotLinked")


async def test_retry_after_is_transient(sessions, user):
    await _link(sessions, user["id"])
    nid = await _queued(sessions, user["id"], {"text": "hello"})
    telegram = FailingTelegram(lambda m: TelegramRetryAfter(m, "Too Many Requests", 5))

    assert await _deliver(sessions, nid, telegram) == DeliveryOutcome.RETRY
    assert (await _row(sessions, nid)).status == NotificationStatus.PENDING


async def test_retry_after_delays_the_next_attempt(sessions, user):
    await _link(sessions, user["id"])
    nid = await _queued(sessions, user["id"], {"text": "hello"})
    telegram = FailingTelegram(lambda m: TelegramRetryAfter(m, "Too Many Requests", 600))

    assert await _deliver(sessions, nid, telegram) == DeliveryOutcome.RETRY
    async with sessions() as s:
        delay = await s.scalar(text("SELECT next_attempt_at - now() FROM notifications"))
    assert timedelta(minutes=9) < delay <= timedelta(minutes=10)


def _network_error(method, original: BaseException) -> TelegramNetworkError:
    """As aiogram's session raises it: the aiohttp error kept on .original."""
    error = TelegramNetworkError(method, f"{type(original).__name__}")
    error.original = original
    return error


def _refused() -> ClientConnectorError:
    key = ConnectionKey("api.telegram.org", 443, True, True, None, None, None)
    return ClientConnectorError(key, ConnectionRefusedError(111, "Connection refused"))


async def test_no_connection_is_transient(sessions, user):
    # DNS failure or a refused connection: the request never left, so retry.
    await _link(sessions, user["id"])
    nid = await _queued(sessions, user["id"], {"text": "hello"})
    telegram = FailingTelegram(lambda m: _network_error(m, _refused()))

    assert await _deliver(sessions, nid, telegram) == DeliveryOutcome.RETRY
    assert (await _row(sessions, nid)).status == NotificationStatus.PENDING


@pytest.mark.parametrize(
    "original", [TimeoutError(), ServerDisconnectedError()], ids=["timeout", "disconnected"]
)
async def test_error_after_sending_is_not_retried(sessions, user, original):
    # The message may have gone out: not sent again.
    await _link(sessions, user["id"])
    nid = await _queued(sessions, user["id"], {"text": "hello"})
    telegram = FailingTelegram(lambda m: _network_error(m, original))

    assert await _deliver(sessions, nid, telegram) == DeliveryOutcome.FAILED


async def test_blocked_bot_fails(sessions, user):
    await _link(sessions, user["id"])
    nid = await _queued(sessions, user["id"], {"text": "hello"})
    telegram = FailingTelegram(lambda m: TelegramForbiddenError(m, "bot was blocked by the user"))

    assert await _deliver(sessions, nid, telegram) == DeliveryOutcome.FAILED
    row = await _row(sessions, nid)
    assert row.status == NotificationStatus.FAILED
    assert row.last_error is not None and "blocked" in row.last_error
