"""The Celery worker (#29): its tasks run the notifications service on the
test database. The broker is not needed: enqueueing is replaced, and the
task bodies run in a thread, since each starts its own event loop."""

import asyncio
from datetime import UTC, datetime

import pytest
from aiogram import Bot
from sqlalchemy import text
from sqlalchemy.ext.asyncio import async_sessionmaker

from app import worker
from app.modules.notifications import service
from app.modules.notifications.models import Notification, NotificationStatus
from app.modules.reminders import service as reminders
from app.modules.telegram.models import TelegramAccount
from tests.telegram_fake import FakeTelegram


@pytest.fixture
def sessions(db_engine):
    return async_sessionmaker(db_engine, expire_on_commit=False)


@pytest.fixture
def enqueued(monkeypatch):
    """Ids the dispatch task enqueues, each with the status its row had,
    in the database, at that moment."""
    seen: list[tuple[int, str]] = []

    def enqueue(notification_id: int) -> None:
        async def status() -> str:
            return await worker.with_session(
                lambda s: s.scalar(
                    text("SELECT status::text FROM notifications WHERE id = :id"),
                    {"id": notification_id},
                )
            )

        seen.append((notification_id, asyncio.run(status())))

    monkeypatch.setattr(worker, "enqueue_delivery", enqueue)
    return seen


async def _create(sessions, user_id: int, key: str) -> int:
    async with sessions() as s:
        n = await service.create_notification(
            s,
            user_id=user_id,
            type="test",
            dedup_key=key,
            scheduled_at=datetime(2020, 1, 1, tzinfo=UTC),
        )
        await s.commit()
        return n.id


async def test_dispatch_task_enqueues_due_notifications_after_committing(
    sessions, user, enqueued, monkeypatch
):
    monkeypatch.setattr(service, "DISPATCH_BATCH", 2)  # several batches in one tick
    ids = [await _create(sessions, user["id"], f"k{i}") for i in range(5)]

    assert await asyncio.to_thread(worker.dispatch_due_notifications.run) == 5
    # Committed before enqueueing: a worker that takes the id at once finds it queued.
    assert enqueued == [(i, "queued") for i in ids]


async def test_one_dispatch_tick_is_bounded(sessions, user, enqueued, monkeypatch):
    monkeypatch.setattr(service, "DISPATCH_BATCH", 2)
    monkeypatch.setattr(worker, "MAX_BATCHES_PER_TICK", 2)
    for i in range(5):
        await _create(sessions, user["id"], f"k{i}")

    assert await asyncio.to_thread(worker.dispatch_due_notifications.run) == 4
    assert await asyncio.to_thread(worker.dispatch_due_notifications.run) == 1  # the next tick


async def test_dispatch_task_fails_sends_a_dead_worker_left(sessions, user, enqueued):
    nid = await _create(sessions, user["id"], "k")
    async with sessions() as s:
        await s.execute(
            text("UPDATE notifications SET status = 'sending', updated_at = '2020-01-01'")
        )
        await s.commit()

    assert await asyncio.to_thread(worker.dispatch_due_notifications.run) == 0
    async with sessions() as s:
        row = await s.get(Notification, nid)
    assert row is not None and row.status == NotificationStatus.FAILED
    assert enqueued == []


async def test_deliver_task_sends_a_queued_notification_once(sessions, user, enqueued):
    nid = await _create(sessions, user["id"], "k")
    await asyncio.to_thread(worker.dispatch_due_notifications.run)

    assert await asyncio.to_thread(worker.deliver_notification.run, nid) == "sent"
    assert await asyncio.to_thread(worker.deliver_notification.run, nid) == "skipped"
    async with sessions() as s:
        row = await s.get(Notification, nid)
    assert row is not None and row.status == NotificationStatus.SENT


async def test_deliver_task_sends_through_telegram_when_the_bot_is_configured(
    sessions, user, enqueued, monkeypatch
):
    monkeypatch.setattr(worker.settings, "TELEGRAM_BOT_TOKEN", "42:test-token")
    monkeypatch.setattr(worker.settings, "TELEGRAM_BOT_USERNAME", "taskflow_test_bot")
    telegram = FakeTelegram()
    monkeypatch.setattr(worker, "make_bot", lambda: Bot(token="42:test-token", session=telegram))
    async with sessions() as s:
        s.add(TelegramAccount(user_id=user["id"], telegram_user_id=777, chat_id=777))
        await s.commit()
    nid = await _create(sessions, user["id"], "k")
    await asyncio.to_thread(worker.dispatch_due_notifications.run)

    assert await asyncio.to_thread(worker.deliver_notification.run, nid) == "sent"
    assert [m.chat_id for m in telegram.sent()] == [777]


def test_beat_schedules_reminders():
    entry = worker.celery_app.conf.beat_schedule["schedule-reminders"]
    assert entry["task"] == worker.schedule_reminders.name == "reminders.schedule"
    assert entry["schedule"] == worker.SCHEDULE_INTERVAL.total_seconds() == 60
    assert entry["options"]["expires"] <= worker.SCHEDULE_INTERVAL.total_seconds()


async def test_schedule_task_stores_and_commits(sessions, user, monkeypatch):
    monkeypatch.setattr(worker.settings, "TELEGRAM_BOT_TOKEN", "42:test-token")
    monkeypatch.setattr(worker.settings, "TELEGRAM_BOT_USERNAME", "taskflow_test_bot")

    # No digests: the user's morning plan and evening summary are due at
    # 9:00 and 18:00 UTC on weekdays, each for an hour, and would add one
    # more at those times of day (#286).
    async def no_digests(session, now):
        return 0

    monkeypatch.setattr(reminders, "schedule_digests", no_digests)
    async with sessions() as s:
        s.add(TelegramAccount(user_id=user["id"], telegram_user_id=777, chat_id=777))
        await s.execute(
            text(
                "INSERT INTO tasks (title, position, priority, status, user_id, due_at) "
                "VALUES ('Report', 1, 3, 'todo', :id, now() + interval '30 minutes')"
            ),
            {"id": user["id"]},
        )
        await s.commit()

    assert await asyncio.to_thread(worker.schedule_reminders.run) == 1
    async with sessions() as s:
        stored = await s.scalar(text("SELECT count(*) FROM notifications"))
    assert stored == 1


def test_worker_start_warns_without_a_bot(caplog, monkeypatch):
    worker.warn_without_bot()
    assert "no reminders" in caplog.text

    caplog.clear()
    monkeypatch.setattr(worker.settings, "TELEGRAM_BOT_TOKEN", "42:test-token")
    monkeypatch.setattr(worker.settings, "TELEGRAM_BOT_USERNAME", "taskflow_test_bot")
    worker.warn_without_bot()
    assert "no reminders" not in caplog.text


def test_worker_start_warns_without_smtp(caplog, monkeypatch):
    """No email would go out, and nothing else would say why (#208)."""
    monkeypatch.setattr(worker.settings, "TELEGRAM_BOT_TOKEN", "42:test-token")
    monkeypatch.setattr(worker.settings, "TELEGRAM_BOT_USERNAME", "taskflow_test_bot")
    worker.warn_without_bot()
    assert "SMTP_HOST is not set" in caplog.text

    caplog.clear()
    monkeypatch.setattr(worker.settings, "SMTP_HOST", "mail.example.com")
    worker.warn_without_bot()
    assert caplog.text == ""


def test_beat_runs_the_dispatcher_and_messages_are_acked_after_the_task():
    conf = worker.celery_app.conf
    entry = conf.beat_schedule["dispatch-due-notifications"]
    assert entry["task"] == worker.dispatch_due_notifications.name
    assert entry["schedule"] == worker.DISPATCH_INTERVAL.total_seconds()
    # A tick a stopped worker did not run is dropped, not piled up.
    assert entry["options"]["expires"] <= worker.DISPATCH_INTERVAL.total_seconds()
    # A worker that dies mid-task leaves the message for another worker;
    # the status guards make the second run harmless.
    assert conf.task_acks_late and conf.task_reject_on_worker_lost
    assert conf.broker_url == worker.settings.REDIS_URL
