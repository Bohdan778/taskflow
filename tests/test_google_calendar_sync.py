"""One-way sync of schedule events to Google Calendar (#39): what the API
writes reaches the connected account's primary calendar through the jobs
the worker runs (app/modules/integrations/sync.py), and Google failing never
touches TaskFlow's own data."""

import logging
from datetime import UTC, datetime, timedelta

import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import async_sessionmaker

from app import worker
from app.modules.integrations import sync

URL = "/api/v1/integrations/google-calendar"
SCHEDULE = "/api/v1/schedule"


# --- helpers ---------------------------------------------------------------


async def _connect(client, user, fake) -> None:
    r = await client.post(f"{URL}/authorize", headers=user["headers"])
    assert r.status_code == 200, r.text
    code, state = fake.consent(r.json()["url"])
    r = await client.post(
        f"{URL}/callback", headers=user["headers"], json={"code": code, "state": state}
    )
    assert r.status_code == 200, r.text


def _at(days: int, hour: int = 10) -> str:
    """A moment `days` from today, in UTC."""
    day = datetime.now(UTC).date() + timedelta(days=days)
    return datetime(day.year, day.month, day.day, hour, tzinfo=UTC).isoformat()


async def _create(client, user, days: int = 1, hour: int = 10, **extra) -> dict:
    body = {"title": "Meeting", "start_time": _at(days, hour), "end_time": _at(days, hour + 1)}
    r = await client.post(SCHEDULE, headers=user["headers"], json=body | extra)
    assert r.status_code == 201, r.text
    return r.json()


async def _sync(db_engine) -> int:
    async with async_sessionmaker(db_engine, expire_on_commit=False)() as session:
        return await sync.sync_due(session)


async def _query(db_engine, sql: str, **params) -> list:
    async with db_engine.begin() as conn:
        result = await conn.execute(text(sql), params)
        return list(result) if result.returns_rows else []


async def _jobs(db_engine) -> list:
    return await _query(db_engine, "SELECT * FROM calendar_sync_jobs ORDER BY event_id")


async def _external_id(db_engine, event_id: int) -> str | None:
    [row] = await _query(
        db_engine, "SELECT external_event_id FROM schedule_events WHERE id = :id", id=event_id
    )
    return row.external_event_id


async def _integration(db_engine):
    [row] = await _query(db_engine, "SELECT * FROM integrations")
    return row


async def _due_now(db_engine) -> None:
    """As if the jobs' waits had passed."""
    await _query(db_engine, "UPDATE calendar_sync_jobs SET next_attempt_at = now()")


# --- the happy path --------------------------------------------------------


async def test_a_new_event_is_added_to_google(client, db_engine, user, fake):
    await _connect(client, user, fake)

    event = await _create(client, user, description="Room 4")
    assert len(await _jobs(db_engine)) == 1
    assert await _sync(db_engine) == 1

    external_id = await _external_id(db_engine, event["id"])
    assert external_id is not None
    assert list(fake.events()) == [external_id]
    google_event = fake.events()[external_id]
    assert google_event["summary"] == "Meeting"
    assert google_event["description"] == "Room 4"
    assert datetime.fromisoformat(google_event["start"]["dateTime"]) == datetime.fromisoformat(
        event["start_time"]
    )
    assert datetime.fromisoformat(google_event["end"]["dateTime"]) == datetime.fromisoformat(
        event["end_time"]
    )
    assert await _jobs(db_engine) == []
    integration = await _integration(db_engine)
    assert integration.last_synced_at is not None
    assert integration.last_error is None
    status = (await client.get(URL, headers=user["headers"])).json()
    assert status["last_synced_at"] is not None
    assert status["last_error"] is None


async def test_a_change_updates_the_same_google_event(client, db_engine, user, fake):
    await _connect(client, user, fake)
    event = await _create(client, user)
    await _sync(db_engine)
    external_id = await _external_id(db_engine, event["id"])

    r = await client.patch(
        f"{SCHEDULE}/{event['id']}",
        headers=user["headers"],
        json={"title": "Moved", "description": None, "end_time": _at(1, 12)},
    )
    assert r.status_code == 200, r.text
    assert await _sync(db_engine) == 1

    assert list(fake.events()) == [external_id]
    google_event = fake.events()[external_id]
    assert google_event["summary"] == "Moved"
    assert google_event["description"] == ""
    assert datetime.fromisoformat(google_event["end"]["dateTime"]) == datetime.fromisoformat(
        _at(1, 12)
    )


async def test_linking_a_task_sends_nothing(client, db_engine, user, fake):
    # The task is not part of the Google event.
    await _connect(client, user, fake)
    event = await _create(client, user)
    await _sync(db_engine)
    r = await client.post("/api/v1/tasks", headers=user["headers"], json={"title": "t"})
    assert r.status_code == 200, r.text

    r = await client.patch(
        f"{SCHEDULE}/{event['id']}", headers=user["headers"], json={"task_id": r.json()["id"]}
    )

    assert r.status_code == 200, r.text
    assert await _jobs(db_engine) == []


async def test_a_deleted_event_is_deleted_in_google(client, db_engine, user, fake):
    await _connect(client, user, fake)
    event = await _create(client, user)
    await _sync(db_engine)

    r = await client.delete(f"{SCHEDULE}/{event['id']}", headers=user["headers"])
    assert r.status_code == 204, r.text
    assert await _sync(db_engine) == 1

    assert fake.events() == {}
    assert await _jobs(db_engine) == []


async def test_an_event_deleted_before_it_was_synced_costs_no_request(
    client, db_engine, user, fake
):
    await _connect(client, user, fake)
    event = await _create(client, user)
    await client.delete(f"{SCHEDULE}/{event['id']}", headers=user["headers"])

    assert await _sync(db_engine) == 1

    assert fake.calls == []
    assert await _jobs(db_engine) == []


async def test_without_a_connection_nothing_is_queued(client, db_engine, user, fake):
    event = await _create(client, user)
    await client.patch(f"{SCHEDULE}/{event['id']}", headers=user["headers"], json={"title": "x"})
    await client.delete(f"{SCHEDULE}/{event['id']}", headers=user["headers"])

    assert await _jobs(db_engine) == []


async def test_only_the_owners_calendar_gets_the_event(client, db_engine, user, other_user, fake):
    await _connect(client, user, fake)
    fake.account = "1002"
    await _connect(client, other_user, fake)

    await _create(client, user, title="Ann's")
    await _create(client, other_user, title="Bob's")
    assert await _sync(db_engine) == 2

    assert [e["summary"] for e in fake.events("1001").values()] == ["Ann's"]
    assert [e["summary"] for e in fake.events("1002").values()] == ["Bob's"]


async def test_connecting_sends_the_events_still_to_come(client, db_engine, user, fake):
    past = await _create(client, user, days=-2, title="Past")
    upcoming = await _create(client, user, days=3, title="Upcoming")

    await _connect(client, user, fake)
    assert await _sync(db_engine) == 1

    assert [e["summary"] for e in fake.events().values()] == ["Upcoming"]
    assert await _external_id(db_engine, past["id"]) is None
    assert await _external_id(db_engine, upcoming["id"]) is not None


async def test_an_event_written_while_connecting_is_not_missed(client, db_engine, user, fake):
    # The event's transaction queues nothing (no integration yet) and the
    # connection's does not see the uncommitted event: unless connecting
    # waits for the user's schedule lock, which every event write holds.
    from app.modules.schedule.service import SCHEDULE_LOCK
    from tests.locks import run_after_commit_of

    r = await client.post(f"{URL}/authorize", headers=user["headers"])
    code, state = fake.consent(r.json()["url"])
    async with db_engine.connect() as conn:
        await conn.execute(
            text("SELECT pg_advisory_xact_lock(:lock, :user)"),
            {"lock": SCHEDULE_LOCK, "user": user["id"]},
        )
        await conn.execute(
            text(
                "INSERT INTO schedule_events (user_id, title, start_time, end_time) VALUES "
                "(:user, 'Racing', now() + interval '1 day', now() + interval '25 hours')"
            ),
            {"user": user["id"]},
        )
        r = await run_after_commit_of(
            conn,
            client.post(
                f"{URL}/callback", headers=user["headers"], json={"code": code, "state": state}
            ),
        )
    assert r.status_code == 200, r.text

    assert await _sync(db_engine) == 1
    assert [e["summary"] for e in fake.events().values()] == ["Racing"]


async def test_a_past_event_that_changes_is_sent_too(client, db_engine, user, fake):
    past = await _create(client, user, days=-2, title="Past")
    await _connect(client, user, fake)
    await _sync(db_engine)

    await client.patch(f"{SCHEDULE}/{past['id']}", headers=user["headers"], json={"title": "Old"})
    assert await _sync(db_engine) == 1

    assert [e["summary"] for e in fake.events().values()] == ["Old"]


async def test_disconnecting_forgets_the_queue_and_leaves_google_alone(
    client, db_engine, user, fake
):
    await _connect(client, user, fake)
    synced = await _create(client, user, days=1)
    await _sync(db_engine)
    await _create(client, user, days=2)

    r = await client.delete(URL, headers=user["headers"])
    assert r.status_code == 204, r.text

    assert await _jobs(db_engine) == []
    assert list(fake.events()) == [await _external_id(db_engine, synced["id"])]


async def test_reconnecting_the_same_account_updates_rather_than_duplicates(
    client, db_engine, user, fake
):
    await _connect(client, user, fake)
    await _create(client, user)
    await _sync(db_engine)

    await client.delete(URL, headers=user["headers"])
    await _connect(client, user, fake)
    assert await _sync(db_engine) == 1

    assert len(fake.events()) == 1


async def test_another_account_gets_its_own_copy(client, db_engine, user, fake):
    await _connect(client, user, fake)
    await _create(client, user)
    await _sync(db_engine)

    fake.account = "1002"
    await _connect(client, user, fake)
    assert await _sync(db_engine) == 1

    assert len(fake.events("1001")) == 1
    assert len(fake.events("1002")) == 1


# --- Google failing --------------------------------------------------------


async def test_google_down_does_not_touch_the_event_and_is_retried(client, db_engine, user, fake):
    await _connect(client, user, fake)
    fake.failures = [(503, "backendError")]

    event = await _create(client, user)
    assert await _sync(db_engine) == 0

    r = await client.get(f"{SCHEDULE}/{event['id']}", headers=user["headers"])
    assert r.status_code == 200, r.text
    [job] = await _jobs(db_engine)
    assert job.attempts == 1
    assert "503" in job.last_error
    [[wait]] = await _query(db_engine, "SELECT next_attempt_at - now() FROM calendar_sync_jobs")
    assert timedelta(seconds=50) < wait <= sync.retry_delay(1)
    assert "503" in (await _integration(db_engine)).last_error
    # Not before its time.
    assert await _sync(db_engine) == 0

    await _due_now(db_engine)
    assert await _sync(db_engine) == 1

    assert len(fake.events()) == 1
    assert await _jobs(db_engine) == []
    assert (await _integration(db_engine)).last_error is None


@pytest.mark.parametrize(
    "failure",
    [
        (500, "backendError"),
        (429, "rateLimitExceeded"),
        (403, "userRateLimitExceeded"),
        (401, "authError"),
        # The Calendar API is off in Google Cloud: retried until it is on.
        (403, "accessNotConfigured"),
    ],
    ids=str,
)
async def test_passing_failures_are_retried(client, db_engine, user, fake, failure):
    await _connect(client, user, fake)
    fake.failures = [failure]
    await _create(client, user)

    await _sync(db_engine)
    await _due_now(db_engine)
    assert await _sync(db_engine) == 1

    assert len(fake.events()) == 1


async def test_google_unreachable_is_retried(client, db_engine, user, fake, monkeypatch):
    from app.modules.integrations import google

    await _connect(client, user, fake)
    await _create(client, user)
    monkeypatch.setattr(google, "TOKEN_URL", "http://127.0.0.1:1/token")

    assert await _sync(db_engine) == 0

    [job] = await _jobs(db_engine)
    assert job.attempts == 1


async def test_passing_failures_are_retried_until_google_answers(client, db_engine, user, fake):
    # A long outage of Google, or of the server's network, loses nothing:
    # the waits grow to an hour and stay there.
    await _connect(client, user, fake)
    failures = 12
    fake.failures = [(503, "backendError")] * failures
    await _create(client, user)

    for _ in range(failures):
        await _sync(db_engine)
        await _due_now(db_engine)
    [job] = await _jobs(db_engine)
    assert job.attempts == failures
    assert sync.retry_delay(failures) == sync.MAX_RETRY_DELAY == timedelta(hours=1)
    assert sync.retry_delay(3) == timedelta(minutes=4)

    assert await _sync(db_engine) == 1
    assert len(fake.events()) == 1
    assert (await _integration(db_engine)).last_error is None


async def test_the_warning_stays_while_an_event_waits_for_a_retry(client, db_engine, user, fake):
    await _connect(client, user, fake)
    fake.failures = [(503, "backendError")]
    await _create(client, user, days=1, title="Failing")
    await _create(client, user, days=2, title="Fine")
    await _sync(db_engine)

    # Another event goes through, but the first one still waits.
    await _create(client, user, days=3, title="Later")
    assert await _sync(db_engine) == 1
    assert "503" in (await _integration(db_engine)).last_error

    await _due_now(db_engine)
    assert await _sync(db_engine) == 1
    assert (await _integration(db_engine)).last_error is None
    assert len(fake.events()) == 3


async def test_an_unexpected_error_holds_up_only_its_event(
    client, db_engine, user, fake, monkeypatch, caplog
):
    from app.modules.integrations import google

    await _connect(client, user, fake)
    await _create(client, user, days=1, title="Unlucky")
    await _create(client, user, days=2, title="Fine")
    put_event = google.put_event
    calls = 0

    async def fails_once(*args, **kwargs):
        nonlocal calls
        calls += 1
        if calls == 1:
            raise RuntimeError("a bug")
        await put_event(*args, **kwargs)

    monkeypatch.setattr(google, "put_event", fails_once)
    with caplog.at_level(logging.ERROR, logger="app"):
        assert await _sync(db_engine) == 1

    assert "RuntimeError" in caplog.text
    [job] = await _jobs(db_engine)
    assert (job.attempts, job.claimed_until) == (1, None)
    await _due_now(db_engine)
    assert await _sync(db_engine) == 1
    assert len(fake.events()) == 2


async def test_a_refused_event_is_not_retried(client, db_engine, user, fake):
    await _connect(client, user, fake)
    fake.failures = [(400, "badRequest")]
    await _create(client, user, days=1, title="Refused")
    await _create(client, user, days=2, title="Fine")

    assert await _sync(db_engine) == 1

    assert await _jobs(db_engine) == []
    assert [e["summary"] for e in fake.events().values()] == ["Fine"]
    assert "400" in (await _integration(db_engine)).last_error


async def test_revoked_access_asks_to_reconnect_and_keeps_the_queue(client, db_engine, user, fake):
    await _connect(client, user, fake)
    fake.revoked.update(fake.refresh_tokens)  # in the Google account's own settings
    await _create(client, user)

    assert await _sync(db_engine) == 0

    integration = await _integration(db_engine)
    assert integration.status == "reconnect_required"
    assert integration.last_error
    [job] = await _jobs(db_engine)
    assert job.attempts == 0
    assert (await client.get(URL, headers=user["headers"])).json()["status"] == (
        "reconnect_required"
    )
    # Nothing is tried while the access is gone.
    await _due_now(db_engine)
    assert await _sync(db_engine) == 0

    await _connect(client, user, fake)
    assert await _sync(db_engine) == 1
    assert len(fake.events()) == 1
    assert (await _integration(db_engine)).status == "connected"


async def test_a_missing_calendar_permission_asks_to_reconnect(client, db_engine, user, fake):
    await _connect(client, user, fake)
    fake.failures = [(403, "insufficientPermissions")]
    await _create(client, user)

    assert await _sync(db_engine) == 0

    assert (await _integration(db_engine)).status == "reconnect_required"
    [job] = await _jobs(db_engine)
    assert job.attempts == 0


async def test_losing_access_midway_keeps_the_reason(client, db_engine, user, fake):
    # The first event goes through, the second finds the permission gone:
    # what went through must not wipe out why the user has to reconnect.
    await _connect(client, user, fake)
    await _create(client, user, days=1)
    await _create(client, user, days=2)
    # The first event's update (not there yet) and insert, then the second's update.
    fake.failures = [(404, "notFound"), (200, "ok"), (403, "insufficientPermissions")]

    assert await _sync(db_engine) == 1

    integration = await _integration(db_engine)
    assert integration.status == "reconnect_required"
    assert integration.last_error


async def test_an_encryption_key_change_asks_to_reconnect(
    client, db_engine, user, fake, monkeypatch
):
    from cryptography.fernet import Fernet

    from app.core.config import settings

    await _connect(client, user, fake)
    await _create(client, user)
    monkeypatch.setattr(settings, "CREDENTIALS_ENCRYPTION_KEY", Fernet.generate_key().decode())

    assert await _sync(db_engine) == 0

    assert (await _integration(db_engine)).status == "reconnect_required"


async def test_a_reconnect_during_the_sync_is_not_marked_broken(client, db_engine, user, fake):
    # The sync works with the old token, which loses the permission; the user
    # connects again meanwhile. The new connection must stay connected.
    await _connect(client, user, fake)
    await _create(client, user)

    async def reconnect() -> None:
        fake.during_request = None
        await _connect(client, user, fake)
        fake.failures = [(403, "insufficientPermissions")]

    fake.during_request = reconnect
    await _sync(db_engine)

    assert (await _integration(db_engine)).status == "connected"
    await _due_now(db_engine)
    assert await _sync(db_engine) == 1


# --- ids, retries and races ------------------------------------------------


async def test_an_event_deleted_in_google_comes_back_on_its_next_change(
    client, db_engine, user, fake
):
    await _connect(client, user, fake)
    event = await _create(client, user)
    await _sync(db_engine)
    first_id = await _external_id(db_engine, event["id"])
    fake.calendars[fake.account][first_id]["status"] = "cancelled"  # deleted in Google

    await client.patch(f"{SCHEDULE}/{event['id']}", headers=user["headers"], json={"title": "x"})
    assert await _sync(db_engine) == 1

    # Google never takes a deleted event's id again: the event gets a new one.
    new_id = await _external_id(db_engine, event["id"])
    assert new_id != first_id
    assert list(fake.events()) == [new_id]
    assert fake.events()[new_id]["summary"] == "x"


async def test_an_insert_that_went_through_unanswered_is_not_duplicated(
    client, db_engine, user, fake
):
    # The first insert reached Google but its answer was lost: the retry
    # sends the same id, and Google's copy is updated, not doubled.
    await _connect(client, user, fake)
    event = await _create(client, user)

    async def lose_the_answer() -> None:
        fake.during_request = None
        external_id = await _external_id(db_engine, event["id"])
        fake.calendars.setdefault(fake.account, {})[external_id] = {"id": external_id}
        fake.failures = [(503, "backendError")]

    fake.during_request = lose_the_answer
    await _sync(db_engine)
    await _due_now(db_engine)
    await _sync(db_engine)

    assert len(fake.events()) == 1
    assert next(iter(fake.events().values()))["summary"] == "Meeting"


async def test_a_change_made_during_the_sync_is_sent_next_time(client, db_engine, user, fake):
    await _connect(client, user, fake)
    event = await _create(client, user, title="Before")

    async def edit() -> None:
        fake.during_request = None
        r = await client.patch(
            f"{SCHEDULE}/{event['id']}", headers=user["headers"], json={"title": "After"}
        )
        assert r.status_code == 200, r.text

    fake.during_request = edit
    await _sync(db_engine)

    [job] = await _jobs(db_engine)
    assert job.attempts == 0
    assert await _sync(db_engine) == 1
    assert [e["summary"] for e in fake.events().values()] == ["After"]


async def test_a_change_during_the_sync_does_not_hand_the_event_to_another_worker(
    client, db_engine, user, fake
):
    # Were the change to free the job, a second worker would send "After"
    # and finish it, and the first one's "Before" would land last for good.
    await _connect(client, user, fake)
    event = await _create(client, user, title="Before")

    second_worker: list[int] = []

    async def edit_then_second_worker() -> None:
        # No asserts in here: the fake would answer an AssertionError with a 500.
        fake.during_request = None
        await client.patch(
            f"{SCHEDULE}/{event['id']}", headers=user["headers"], json={"title": "After"}
        )
        second_worker.append(await _sync(db_engine))

    fake.during_request = edit_then_second_worker
    await _sync(db_engine)

    assert second_worker == [0]  # the first worker still held it
    assert await _sync(db_engine) == 1  # the change goes out at once, not after the lease
    assert [e["summary"] for e in fake.events().values()] == ["After"]


async def test_a_delete_during_the_first_sync_removes_the_google_copy(
    client, db_engine, user, fake
):
    await _connect(client, user, fake)
    event = await _create(client, user)

    async def delete() -> None:
        fake.during_request = None
        r = await client.delete(f"{SCHEDULE}/{event['id']}", headers=user["headers"])
        assert r.status_code == 204, r.text

    fake.during_request = delete
    await _sync(db_engine)
    await _sync(db_engine)

    assert fake.events() == {}
    assert await _jobs(db_engine) == []


async def test_a_claimed_job_is_not_taken_twice(client, db_engine, user, fake):
    # Two workers with -B: the second finds nothing while the first holds it.
    await _connect(client, user, fake)
    await _create(client, user)

    second: list[int] = []

    async def second_worker() -> None:
        fake.during_request = None
        second.append(await _sync(db_engine))

    fake.during_request = second_worker
    assert await _sync(db_engine) == 1
    assert second == [0]
    assert len(fake.calls) == 2  # the first worker's update and insert only


async def test_no_secret_reaches_the_log(client, db_engine, user, fake, caplog):
    await _connect(client, user, fake)
    fake.failures = [(503, "backendError")]
    await _create(client, user)

    with caplog.at_level(logging.DEBUG, logger="app"):
        await _sync(db_engine)
        await _due_now(db_engine)
        await _sync(db_engine)

    for secret in [*fake.refresh_tokens, *fake.access_tokens]:
        assert secret not in caplog.text


async def test_one_run_takes_several_batches(client, db_engine, user, fake):
    await _connect(client, user, fake)
    for day in range(1, 4):
        await _create(client, user, days=day)

    async with async_sessionmaker(db_engine, expire_on_commit=False)() as session:
        assert await sync.sync_due(session, limit=1, max_batches=2) == 2
        assert await sync.sync_due(session, limit=1, max_batches=5) == 1

    assert len(fake.events()) == 3


# --- the worker ------------------------------------------------------------


def test_the_worker_runs_the_sync_on_a_schedule():
    entry = worker.celery_app.conf.beat_schedule["sync-google-calendar"]
    assert entry["task"] == "calendar.sync"
    assert entry["schedule"] == worker.CALENDAR_SYNC_INTERVAL.total_seconds()


async def test_the_worker_task_syncs(client, db_engine, user, fake):
    import asyncio

    await _connect(client, user, fake)
    await _create(client, user)

    assert await asyncio.to_thread(worker.sync_google_calendar) == 1
    assert len(fake.events()) == 1


def test_the_worker_task_does_nothing_without_google(monkeypatch):
    monkeypatch.setattr(worker, "with_session", lambda fn: pytest.fail("ran"))

    assert worker.sync_google_calendar() == 0
