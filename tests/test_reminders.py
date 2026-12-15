"""Reminders (#32): the scheduler stores one Notification per reminder that is
due, for users with a linked Telegram account, and running it again (or
twice at once) stores nothing more.

Deadlines and starts are set relative to now; the scheduler compares them
with the database clock, the same clock as this machine's."""

import asyncio
from datetime import UTC, date, datetime, timedelta
from zoneinfo import ZoneInfo

import pytest
from sqlalchemy import func, select, text
from sqlalchemy.dialects import postgresql
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import async_sessionmaker

from app.core.config import settings
from app.modules.notifications.models import Notification
from app.modules.reminders import service as reminders
from app.modules.tasks import service as task_service
from app.modules.tasks.models import Task
from app.modules.telegram import bot
from app.modules.telegram import service as telegram_service
from app.modules.telegram.models import TelegramAccount

SETTINGS = "/api/v1/users/me/settings"
TASKS = "/api/v1/tasks"
EVENTS = "/api/v1/schedule"
KYIV = ZoneInfo("Europe/Kyiv")


@pytest.fixture
def sessions(db_engine):
    return async_sessionmaker(db_engine, expire_on_commit=False)


@pytest.fixture
async def linked(client, sessions, user):
    """The user, in Kyiv, with Telegram linked."""
    r = await client.patch(SETTINGS, json={"timezone": "Europe/Kyiv"}, headers=user["headers"])
    assert r.status_code == 200, r.text
    async with sessions() as s:
        s.add(TelegramAccount(user_id=user["id"], telegram_user_id=777, chat_id=777))
        await s.commit()
    return user


def _iso(when: datetime) -> str:
    return when.isoformat().replace("+00:00", "Z")


async def _task(client, user, due_in: timedelta | None, title: str = "Write report") -> int:
    body: dict = {"title": title}
    if due_in is not None:
        body["due_at"] = _iso(datetime.now(UTC).replace(microsecond=0) + due_in)
    r = await client.post(TASKS, json=body, headers=user["headers"])
    assert r.status_code == 200, r.text
    return r.json()["id"]


async def _event(client, user, starts_in: timedelta, title: str = "Standup") -> int:
    start = datetime.now(UTC).replace(microsecond=0) + starts_in
    body = {
        "title": title,
        "start_time": _iso(start),
        "end_time": _iso(start + timedelta(minutes=30)),
    }
    r = await client.post(EVENTS, json=body, headers=user["headers"])
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def _run(sessions, schedule) -> int:
    async with sessions() as s:
        found = await schedule(s)
        await s.commit()
        return found


async def _stored(sessions, type_: str) -> list[Notification]:
    async with sessions() as s:
        rows = await s.scalars(
            select(Notification).where(Notification.type == type_).order_by(Notification.id)
        )
        return list(rows)


async def _settings(client, user, **fields) -> None:
    r = await client.patch(SETTINGS, json=fields, headers=user["headers"])
    assert r.status_code == 200, r.text


# --- task deadlines -----------------------------------------------------------


async def test_task_due_within_lead_creates_one(client, sessions, linked):
    task_id = await _task(client, linked, timedelta(minutes=30))

    assert await _run(sessions, reminders.schedule_task_due) == 1

    [n] = await _stored(sessions, reminders.TASK_DUE)
    assert n.user_id == linked["id"]
    assert n.scheduled_at <= datetime.now(UTC)
    assert n.payload["task_id"] == task_id
    due = datetime.fromisoformat(n.payload["due_at"])
    assert n.dedup_key == f"task_due:{task_id}:{int(due.timestamp())}"
    assert datetime.fromisoformat(n.payload["expires_at"]) == due  # not sent once it passed
    text = n.payload["text"]
    assert "Write report" in text and f"#{task_id}" in text
    assert f"{due.astimezone(KYIV):%H:%M}" in text  # the user's local time


async def test_task_due_skips_tasks_hidden_by_the_visible_predicate(
    client, sessions, linked, monkeypatch
):
    """#300: a hidden task gets no deadline reminder."""
    shown = await _task(client, linked, timedelta(minutes=30), title="shown")
    await _task(client, linked, timedelta(minutes=30), title="hidden")
    monkeypatch.setattr(task_service, "visible_tasks", lambda: Task.title != "hidden")

    assert await _run(sessions, reminders.schedule_task_due) == 1
    [n] = await _stored(sessions, reminders.TASK_DUE)
    assert n.payload["task_id"] == shown


async def test_stored_reminder_of_a_task_hidden_later_is_not_current(
    client, sessions, linked, monkeypatch
):
    """#300: a deadline reminder stored before its task was hidden is not
    sent, like one whose task was deleted."""
    await _task(client, linked, timedelta(minutes=30), title="hidden")
    assert await _run(sessions, reminders.schedule_task_due) == 1
    [n] = await _stored(sessions, reminders.TASK_DUE)
    async with sessions() as s:
        assert await reminders.still_current(s, n)

    monkeypatch.setattr(task_service, "visible_tasks", lambda: Task.title != "hidden")
    async with sessions() as s:
        assert not await reminders.still_current(s, n)


async def test_snooze_of_a_hidden_task_is_gone(client, sessions, linked, monkeypatch):
    """#300: Snooze under an older reminder does not store one for a task
    hidden since."""
    task_id = await _task(client, linked, timedelta(hours=2), title="hidden")
    async with sessions() as s:
        due = (await s.get(Task, task_id)).due_at
    monkeypatch.setattr(task_service, "visible_tasks", lambda: Task.title != "hidden")

    async with sessions() as s:
        result = await reminders.snooze(s, linked["id"], "t", task_id, due, 10, 1)

    assert result.outcome == reminders.SnoozeOutcome.GONE


async def test_task_due_outside_lead_creates_none(client, sessions, linked):
    await _task(client, linked, timedelta(hours=2))
    assert await _run(sessions, reminders.schedule_task_due) == 0
    assert await _stored(sessions, reminders.TASK_DUE) == []


async def test_custom_lead(client, sessions, linked):
    await _settings(client, linked, task_due_lead_minutes=180)
    await _task(client, linked, timedelta(hours=2))
    assert await _run(sessions, reminders.schedule_task_due) == 1


async def test_rerun_is_idempotent(client, sessions, linked):
    await _task(client, linked, timedelta(minutes=30))
    assert await _run(sessions, reminders.schedule_task_due) == 1
    assert await _run(sessions, reminders.schedule_task_due) == 0
    assert len(await _stored(sessions, reminders.TASK_DUE)) == 1


async def test_concurrent_runs_create_one(client, sessions, linked):
    await _task(client, linked, timedelta(minutes=30))
    await asyncio.gather(*(_run(sessions, reminders.schedule_task_due) for _ in range(2)))
    assert len(await _stored(sessions, reminders.TASK_DUE)) == 1


async def test_moved_deadline_reminds_again(client, sessions, linked):
    task_id = await _task(client, linked, timedelta(minutes=30))
    await _run(sessions, reminders.schedule_task_due)
    new_due = _iso(datetime.now(UTC).replace(microsecond=0) + timedelta(minutes=45))
    r = await client.patch(
        f"{TASKS}/{task_id}", json={"due_at": new_due}, headers=linked["headers"]
    )
    assert r.status_code == 200, r.text

    assert await _run(sessions, reminders.schedule_task_due) == 1
    assert len({n.dedup_key for n in await _stored(sessions, reminders.TASK_DUE)}) == 2


async def test_lead_change_does_not_remind_again(client, sessions, linked):
    await _task(client, linked, timedelta(minutes=30))
    await _run(sessions, reminders.schedule_task_due)
    await _settings(client, linked, task_due_lead_minutes=90)

    assert await _run(sessions, reminders.schedule_task_due) == 0
    assert len(await _stored(sessions, reminders.TASK_DUE)) == 1


async def test_late_run_still_reminds_before_target(client, sessions, linked):
    # Its reminder was due 50 minutes ago (a stopped worker): sent once, now.
    await _task(client, linked, timedelta(minutes=10))
    assert await _run(sessions, reminders.schedule_task_due) == 1


async def test_past_target_never_reminds(client, sessions, linked):
    await _task(client, linked, timedelta(minutes=-10))
    assert await _run(sessions, reminders.schedule_task_due) == 0


async def test_done_task_and_no_due_skipped(client, sessions, linked):
    done = await _task(client, linked, timedelta(minutes=30))
    r = await client.patch(
        f"{TASKS}/{done}/status", json={"status": "done"}, headers=linked["headers"]
    )
    assert r.status_code == 200, r.text
    await _task(client, linked, None)

    assert await _run(sessions, reminders.schedule_task_due) == 0


async def test_unlinked_user_skipped(client, sessions, user):
    await _task(client, user, timedelta(minutes=30))
    assert await _run(sessions, reminders.schedule_task_due) == 0


async def test_disabled_switch_skipped(client, sessions, linked):
    await _settings(client, linked, remind_task_due=False)
    await _task(client, linked, timedelta(minutes=30))
    assert await _run(sessions, reminders.schedule_task_due) == 0


async def test_only_linked_users_are_reminded(client, sessions, linked, other_user):
    await _task(client, linked, timedelta(minutes=30))
    await _task(client, other_user, timedelta(minutes=30))  # not linked

    assert await _run(sessions, reminders.schedule_task_due) == 1
    [n] = await _stored(sessions, reminders.TASK_DUE)
    assert n.user_id == linked["id"]


# --- event starts -------------------------------------------------------------


async def test_task_due_reminder_is_html_and_escaped(client, sessions, linked):
    """#200: the reminder in HTML, the title shown as typed."""
    task_id = await _task(client, linked, timedelta(minutes=30), title="Pay <rent> & bills")

    assert await _run(sessions, reminders.schedule_task_due) == 1

    [n] = await _stored(sessions, reminders.TASK_DUE)
    assert n.payload["parse_mode"] == "HTML"
    title, details = n.payload["text"].split("\n")
    assert title == "⏰ <b>Pay &lt;rent&gt; &amp; bills</b>"
    due = datetime.fromisoformat(n.payload["due_at"]).astimezone(KYIV)
    assert details.startswith("<i>Due at ") and details.endswith(f"{due:%H:%M} · #{task_id}</i>")


async def test_event_start_reminder_is_html_and_escaped(client, sessions, linked):
    await _event(client, linked, timedelta(minutes=10), title="Stand & up")

    assert await _run(sessions, reminders.schedule_event_start) == 1

    [n] = await _stored(sessions, reminders.EVENT_START)
    assert n.payload["parse_mode"] == "HTML"
    title, details = n.payload["text"].split("\n")
    assert title == "📅 <b>Stand &amp; up</b>"
    start = datetime.fromisoformat(n.payload["start_time"]).astimezone(KYIV)
    end = start + timedelta(minutes=30)
    assert details.startswith("<i>Starts at ")
    assert details.endswith(f"{start:%H:%M}, until {end:%H:%M}</i>")


async def test_event_start_within_lead_creates_one(client, sessions, linked):
    event_id = await _event(client, linked, timedelta(minutes=10))

    assert await _run(sessions, reminders.schedule_event_start) == 1

    [n] = await _stored(sessions, reminders.EVENT_START)
    start = datetime.fromisoformat(n.payload["start_time"])
    assert n.payload["event_id"] == event_id
    assert n.dedup_key == f"event_start:{event_id}:{int(start.timestamp())}"
    assert datetime.fromisoformat(n.payload["expires_at"]) == start
    assert "Standup" in n.payload["text"]
    assert f"{start.astimezone(KYIV):%H:%M}" in n.payload["text"]


async def test_event_start_outside_lead_creates_none(client, sessions, linked):
    await _event(client, linked, timedelta(minutes=30))
    assert await _run(sessions, reminders.schedule_event_start) == 0


async def test_event_start_custom_lead(client, sessions, linked):
    await _settings(client, linked, event_start_lead_minutes=60)
    await _event(client, linked, timedelta(minutes=30))
    assert await _run(sessions, reminders.schedule_event_start) == 1


async def test_event_start_idempotent(client, sessions, linked):
    await _event(client, linked, timedelta(minutes=10))
    assert await _run(sessions, reminders.schedule_event_start) == 1
    assert await _run(sessions, reminders.schedule_event_start) == 0
    assert len(await _stored(sessions, reminders.EVENT_START)) == 1


async def test_event_start_switch_off(client, sessions, linked):
    await _settings(client, linked, remind_event_start=False)
    await _event(client, linked, timedelta(minutes=10))
    assert await _run(sessions, reminders.schedule_event_start) == 0


async def test_started_event_not_reminded(client, sessions, linked):
    await _event(client, linked, timedelta(minutes=-5))
    assert await _run(sessions, reminders.schedule_event_start) == 0


# --- the per-minute candidate queries (#172) ---------------------------------


def _index_conds(plan: dict, index: str) -> list[str]:
    """The Index Cond of every node of `plan` that reads `index`."""
    found = [plan.get("Index Cond", "")] if plan.get("Index Name") == index else []
    for child in plan.get("Plans", []):
        found += _index_conds(child, index)
    return found


# Users with Telegram linked and their tasks and events, one every 7 hours
# over the next week: a day's window holds a few of each user's rows. On
# empty, never analysed tables the planner has no statistics to weigh the
# indexes by, and PostgreSQL 19 then reached the events of each linked user
# through the overlap constraint's (user_id, ...) index instead (#274).
_PLAN_USERS = 20
_PLAN_ROWS_PER_USER = 25
# Only the users seeded here, should the test ever get a user fixture too.
_PLAN_OWN = "email LIKE 'plan%@example.com'"
_PLAN_SEED = [
    "INSERT INTO users (email, password_hash)"
    " SELECT 'plan' || g || '@example.com', 'x' FROM generate_series(1, :users) g",
    f"INSERT INTO user_settings (user_id) SELECT id FROM users WHERE {_PLAN_OWN}",
    "INSERT INTO telegram_accounts (user_id, telegram_user_id, chat_id)"
    f" SELECT id, id, id FROM users WHERE {_PLAN_OWN}",
    "INSERT INTO tasks (user_id, title, priority, status, position, due_at)"
    " SELECT u.id, 't', 3, 'todo', r, now() + make_interval(hours => r * 7 + u.id % 7)"
    f" FROM users u, generate_series(0, :rows - 1) r WHERE {_PLAN_OWN}",
    "INSERT INTO schedule_events (user_id, title, start_time, end_time)"
    " SELECT u.id, 'e', now() + make_interval(hours => r * 7 + u.id % 7),"
    " now() + make_interval(hours => r * 7 + u.id % 7, mins => 30)"
    f" FROM users u, generate_series(0, :rows - 1) r WHERE {_PLAN_OWN}",
    "ANALYZE users, user_settings, telegram_accounts, tasks, schedule_events, notifications",
]


@pytest.mark.parametrize(
    ("candidates", "index", "column"),
    [
        (reminders.task_due_candidates, "ix_tasks_due_at", "due_at"),
        (reminders.event_start_candidates, "ix_schedule_events_start_time", "start_time"),
    ],
)
async def test_candidates_read_only_the_next_day_through_an_index(
    sessions, candidates, index, column
):
    """Every minute: not all the future tasks or events, only those of the
    next MAX_LEAD_MINUTES, found through the index on their time. Seq scans
    are off, as tables this small would otherwise be read whole. The rows and
    the column statistics are rolled back with the transaction; the table
    sizes ANALYZE writes to pg_class are not, which changes the plans of later
    tests but not their results."""
    query = candidates(reminders.BATCH).compile(
        dialect=postgresql.dialect(), compile_kwargs={"literal_binds": True}
    )
    async with sessions() as session:
        for statement in _PLAN_SEED:
            await session.execute(
                text(statement), {"users": _PLAN_USERS, "rows": _PLAN_ROWS_PER_USER}
            )
        await session.execute(text("SET LOCAL enable_seqscan = off"))
        plan = (await session.execute(text(f"EXPLAIN (FORMAT JSON) {query}"))).scalar_one()
        await session.rollback()

    conds = _index_conds(plan[0]["Plan"], index)
    assert conds, f"{index} is not used"
    # Both bounds in the index condition: after now, and within a day. Not
    # the exact text, which a Postgres release may print differently.
    assert any(column in c and "now()" in c and ">" in c and "<=" in c for c in conds), conds


# --- morning plan and evening summary ----------------------------------------
# Monday 7 Dec 2026; Kyiv is UTC+2 in winter, so 09:00 there is 07:00 UTC.


def _utc(day: int, hour: int, minute: int = 0) -> datetime:
    return datetime(2026, 12, day, hour, minute, tzinfo=UTC)


def _digests(now: datetime):
    return lambda s: reminders.schedule_digests(s, now)


async def _keys(sessions, type_: str) -> list[str]:
    return [n.dedup_key for n in await _stored(sessions, type_)]


async def test_morning_plan_at_local_work_day_start(client, sessions, linked):
    await _settings(client, linked, evening_summary=False)

    assert await _run(sessions, _digests(_utc(7, 6, 59))) == 0  # 08:59 in Kyiv
    assert await _run(sessions, _digests(_utc(7, 7, 0))) == 1  # 09:00 in Kyiv

    [n] = await _stored(sessions, reminders.MORNING_PLAN)
    assert n.dedup_key == "morning_plan:2026-12-07"
    assert n.payload["text"].startswith("<b>☀️ Good morning!</b>\n\n<b>Today, Mon 7 Dec</b>")
    assert "expires_at" not in n.payload  # a late plan is still worth reading
    assert n.payload["parse_mode"] == "HTML"


async def test_morning_plan_skips_non_work_day(client, sessions, linked):
    assert await _run(sessions, _digests(_utc(12, 7, 0))) == 0  # Saturday


async def test_morning_plan_not_after_grace(client, sessions, linked):
    assert await _run(sessions, _digests(_utc(7, 8, 0))) == 0  # an hour late
    assert await _run(sessions, _digests(_utc(7, 7, 59))) == 1


async def test_morning_plan_idempotent(client, sessions, linked):
    assert await _run(sessions, _digests(_utc(7, 7, 0))) == 1
    assert await _run(sessions, _digests(_utc(7, 7, 1))) == 0
    assert await _keys(sessions, reminders.MORNING_PLAN) == ["morning_plan:2026-12-07"]


async def test_late_morning_plan_comes_after_midnight_once(client, sessions, linked):
    # #173: a day starting at 23:30 keeps its hour of grace past midnight.
    await _settings(
        client, linked, work_day_start="23:30", work_day_end="00:00", evening_summary=False
    )

    # The worker was down from 23:00 Monday until 00:10 Tuesday in Kyiv.
    assert await _run(sessions, _digests(_utc(7, 22, 10))) == 1
    assert await _run(sessions, _digests(_utc(7, 22, 20))) == 0
    assert await _keys(sessions, reminders.MORNING_PLAN) == ["morning_plan:2026-12-07"]
    # Monday's plan, though it comes on Tuesday.
    [n] = await _stored(sessions, reminders.MORNING_PLAN)
    assert "Today, Mon 7 Dec" in n.payload["text"]


async def test_late_morning_plan_grace_ends_an_hour_after_the_start(client, sessions, linked):
    await _settings(
        client, linked, work_day_start="23:30", work_day_end="00:00", evening_summary=False
    )

    # Nothing is stored yet, so only the end of the hour can say no.
    assert await _run(sessions, _digests(_utc(7, 22, 30))) == 0  # 00:30 in Kyiv
    assert await _run(sessions, _digests(_utc(7, 22, 29))) == 1  # 00:29


async def test_late_morning_plan_of_a_work_day_comes_on_a_day_off(client, sessions, linked):
    await _settings(
        client, linked, work_day_start="23:30", work_day_end="00:00", evening_summary=False
    )

    # Friday's plan; 00:10 is already Saturday, which is not a work day.
    assert await _run(sessions, _digests(_utc(11, 22, 10))) == 1
    [n] = await _stored(sessions, reminders.MORNING_PLAN)
    assert "Today, Fri 11 Dec" in n.payload["text"]
    assert await _keys(sessions, reminders.MORNING_PLAN) == ["morning_plan:2026-12-11"]


async def test_evening_summary_at_work_day_end(client, sessions, linked):
    assert await _run(sessions, _digests(_utc(7, 16, 0))) == 1  # 18:00 in Kyiv
    assert await _keys(sessions, reminders.EVENING_SUMMARY) == ["evening_summary:2026-12-07"]
    assert (
        (await _stored(sessions, reminders.EVENING_SUMMARY))[0]
        .payload["text"]
        .startswith("<b>🌙 Evening summary, Mon 7 Dec</b>")
    )


async def test_evening_summary_at_midnight_end(client, sessions, linked):
    await _settings(client, linked, work_day_start="16:00", work_day_end="00:00")

    # 00:00 on Tuesday in Kyiv ends Monday: Monday's summary.
    assert await _run(sessions, _digests(_utc(7, 22, 0))) == 1
    assert await _keys(sessions, reminders.EVENING_SUMMARY) == ["evening_summary:2026-12-07"]


async def test_evening_summary_at_midnight_end_of_non_work_day(client, sessions, linked):
    await _settings(
        client, linked, work_day_start="16:00", work_day_end="00:00", work_days=[2, 3, 4, 5]
    )
    # Monday is not a work day: nothing at Tuesday's 00:00, though Tuesday is.
    assert await _run(sessions, _digests(_utc(7, 22, 0))) == 0


async def test_evening_summary_text(client, sessions, linked):
    done = await _task(client, linked, None, title="Send invoice & <receipt>")
    r = await client.patch(
        f"{TASKS}/{done}/status", json={"status": "done"}, headers=linked["headers"]
    )
    assert r.status_code == 200, r.text
    await _task(client, linked, timedelta(hours=-1), title="Call bank")  # overdue, still open
    await _task(client, linked, None, title="Someday")  # no deadline: not in the summary

    async with sessions() as s:
        now = datetime.now(KYIV)
        text = await bot.evening_summary_text(s, linked["id"], now.date(), now)

    lines = text.split("\n")
    assert lines[0] == f"<b>🌙 Evening summary, {now:%a} {now.day} {now:%b}</b>"
    assert lines[2:4] == ["<b>✅ Done (1)</b>", "✓ Send invoice &amp; &lt;receipt&gt;"]
    assert lines[5:7] == ["<b>⏳ Still open (1)</b>", "<b>Call bank</b>  ·  P3"]
    assert lines[7].startswith("<i>") and lines[7].endswith("</i>")
    assert "Someday" not in text
    assert lines[-1] == "<i>No events tomorrow.</i>"


async def test_day_summary_follows_the_visible_tasks_predicate(
    client, sessions, linked, monkeypatch
):
    """#300: a task hidden by the shared predicate is neither in the done
    list nor in its count, nor among the still-open ones."""
    for title in ("shown", "hidden"):
        task_id = await _task(client, linked, None, title=title)
        r = await client.patch(
            f"{TASKS}/{task_id}/status", json={"status": "done"}, headers=linked["headers"]
        )
        assert r.status_code == 200, r.text
    await _task(client, linked, timedelta(hours=-1), title="hidden")  # overdue, open
    # raising=False: before #300 the name is missing, and the test then fails
    # on what the summary shows rather than on the patch.
    monkeypatch.setattr(
        task_service, "visible_tasks", lambda: Task.title != "hidden", raising=False
    )

    async with sessions() as s:
        summary = await telegram_service.day_summary(s, linked["id"], datetime.now(KYIV).date())

    assert [t.title for t in summary.done] == ["shown"]
    assert summary.done_total == 1
    assert (summary.open, summary.open_total) == ([], 0)


async def _event_at(client, user, start: datetime) -> None:
    body = {
        "title": "Standup",
        "start_time": _iso(start),
        "end_time": _iso(start + timedelta(minutes=30)),
    }
    r = await client.post(EVENTS, json=body, headers=user["headers"])
    assert r.status_code == 201, r.text


@pytest.mark.parametrize(
    ("sent_at", "label"),
    [
        (datetime(2026, 12, 7, 18, 0, tzinfo=KYIV), "Tomorrow: 1 event."),
        # #173: a day that ends at 00:00 is summed up on the next day, whose
        # events are then today's.
        (datetime(2026, 12, 8, 0, 0, tzinfo=KYIV), "Today: 1 event."),
    ],
)
async def test_evening_summary_names_the_next_day(client, sessions, linked, sent_at, label):
    await _event_at(client, linked, datetime(2026, 12, 8, 10, 0, tzinfo=KYIV))
    async with sessions() as s:
        text = await bot.evening_summary_text(s, linked["id"], date(2026, 12, 7), sent_at)
    assert text.splitlines()[-1] == f"<i>{label}</i>"


async def test_evening_summary_after_midnight_without_events(client, sessions, linked):
    sent_at = datetime(2026, 12, 8, 0, 0, tzinfo=KYIV)
    async with sessions() as s:
        text = await bot.evening_summary_text(s, linked["id"], date(2026, 12, 7), sent_at)
    assert text.splitlines()[-1] == "<i>No events today.</i>"
    # "Today" is the next day here; the summed-up day is named otherwise.
    assert "Nothing left from the day." in text
    assert "Nothing left for today." not in text


async def test_digest_switches_off(client, sessions, linked):
    await _settings(client, linked, morning_plan=False, evening_summary=False)
    assert await _run(sessions, _digests(_utc(7, 7, 0))) == 0
    assert await _run(sessions, _digests(_utc(7, 16, 0))) == 0


async def test_digest_unlinked_skipped(client, sessions, user):
    assert await _run(sessions, _digests(_utc(7, 7, 0))) == 0
    assert await _run(sessions, _digests(_utc(7, 16, 0))) == 0


@pytest.fixture
async def two_linked(client, sessions, linked, other_user):
    """linked, and other_user also in Kyiv with Telegram linked."""
    await _settings(client, other_user, timezone="Europe/Kyiv")
    async with sessions() as s:
        s.add(TelegramAccount(user_id=other_user["id"], telegram_user_id=778, chat_id=778))
        await s.commit()
    return linked, other_user


async def test_a_failing_digest_does_not_stop_the_others(sessions, two_linked, monkeypatch):
    first, second = two_linked
    real = bot.morning_plan_text

    async def failing_for_first(session, user_id, day):
        if user_id == first["id"]:
            raise RuntimeError("broken data")
        return await real(session, user_id, day)

    monkeypatch.setattr(bot, "morning_plan_text", failing_for_first)

    await _run(sessions, _digests(_utc(7, 7, 0)))

    assert [n.user_id for n in await _stored(sessions, reminders.MORNING_PLAN)] == [second["id"]]


async def test_a_failing_reminder_does_not_stop_the_others(client, sessions, linked, monkeypatch):
    real = bot.task_due_text

    def failing_for_broken(task, now):
        if task.title == "broken":
            raise RuntimeError("broken data")
        return real(task, now)

    monkeypatch.setattr(bot, "task_due_text", failing_for_broken)
    await _task(client, linked, timedelta(minutes=20), title="broken")
    ok = await _task(client, linked, timedelta(minutes=30))

    await _run(sessions, reminders.schedule_task_due)

    assert [n.payload["task_id"] for n in await _stored(sessions, reminders.TASK_DUE)] == [ok]


async def test_a_database_error_skips_the_reminder_and_keeps_its_text_out_of_the_log(
    client, sessions, linked, caplog, monkeypatch
):
    # PostgreSQL refuses \u0000 in jsonb: the INSERT itself fails, in its savepoint.
    real = bot.task_due_text
    monkeypatch.setattr(
        bot,
        "task_due_text",
        lambda task, now: "Secret plan \x00" if task.title == "broken" else real(task, now),
    )
    await _task(client, linked, timedelta(minutes=20), title="broken")
    ok = await _task(client, linked, timedelta(minutes=30))

    await _run(sessions, reminders.schedule_task_due)

    assert [n.payload["task_id"] for n in await _stored(sessions, reminders.TASK_DUE)] == [ok]
    assert "reminder" in caplog.text  # the failure is logged
    assert "Secret plan" not in caplog.text  # without the payload


async def test_a_timezone_the_system_lacks_skips_only_that_user(sessions, two_linked):
    first, second = two_linked
    # Validated on save; here the system's zone data no longer has it.
    async with sessions() as s:
        await s.execute(
            text("UPDATE user_settings SET timezone = 'Mars/Olympus' WHERE user_id = :id"),
            {"id": first["id"]},
        )
        await s.commit()

    await _run(sessions, _digests(_utc(7, 7, 0)))

    assert [n.user_id for n in await _stored(sessions, reminders.MORNING_PLAN)] == [second["id"]]


async def test_a_lost_connection_stops_the_run(client, sessions, linked, monkeypatch):
    # Not one reminder's fault: the run fails at once, not row after row.
    calls = 0

    async def lost(*args, **kwargs):
        nonlocal calls
        calls += 1
        raise DBAPIError("INSERT", {}, ConnectionResetError(), connection_invalidated=True)

    monkeypatch.setattr(reminders, "create_notification", lost)
    await _task(client, linked, timedelta(minutes=20))
    await _task(client, linked, timedelta(minutes=30))

    with pytest.raises(DBAPIError):
        await _run(sessions, reminders.schedule_task_due)
    assert calls == 1


@pytest.fixture
def bot_configured(monkeypatch):
    monkeypatch.setattr(settings, "TELEGRAM_BOT_TOKEN", "42:test-token")
    monkeypatch.setattr(settings, "TELEGRAM_BOT_USERNAME", "taskflow_test_bot")


async def test_nothing_is_scheduled_without_a_bot(client, sessions, linked):
    # The worker could only log them and mark them sent: none is stored.
    await _task(client, linked, timedelta(minutes=30))
    await _event(client, linked, timedelta(minutes=10))
    assert await _run(sessions, reminders.schedule_reminders) == 0
    async with sessions() as s:
        assert await s.scalar(select(func.count()).select_from(Notification)) == 0


async def test_schedule_reminders_runs_every_kind(
    client, sessions, linked, bot_configured, monkeypatch
):
    # The digests are stood in for: the real ones are due at the user's
    # local hours (the morning plan from 9:00, the summary from 18:00, each
    # for an hour), and would add one more at those times of day (#286).
    # They have tests of their own; this one checks that each kind runs.
    seen: list[datetime] = []

    async def digests(session, now):
        seen.append(now)
        return 1

    monkeypatch.setattr(reminders, "schedule_digests", digests)
    await _task(client, linked, timedelta(minutes=30))
    await _event(client, linked, timedelta(minutes=10))

    assert await _run(sessions, reminders.schedule_reminders) == 3
    # One of each: a sum of 3 would also come from one kind run twice.
    assert len(await _stored(sessions, reminders.TASK_DUE)) == 1
    assert len(await _stored(sessions, reminders.EVENT_START)) == 1
    # The digests get the database clock, as an aware moment.
    assert len(seen) == 1
    assert seen[0].tzinfo is not None
    assert abs(seen[0] - datetime.now(UTC)) < timedelta(minutes=1)


# --- #201: habits in the digests ----------------------------------------------

HABITS = "/api/v1/habits"
WEEKENDS = 0b1100000


async def _habit(client, user, name: str, **fields) -> int:
    r = await client.post(HABITS, json={"name": name, **fields}, headers=user["headers"])
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def test_morning_plan_lists_todays_habits(client, sessions, linked):
    await _settings(client, linked, evening_summary=False)
    await _habit(client, linked, "Read")
    await _habit(client, linked, "Water", target=8)
    await _habit(client, linked, "Hike", frequency_type="weekdays", frequency_value=WEEKENDS)

    assert await _run(sessions, _digests(_utc(7, 7, 0))) == 1  # Monday

    [n] = await _stored(sessions, reminders.MORNING_PLAN)
    assert "<b>🔁 Habits</b>\n⬜ Read\n⬜ Water 0/8" in n.payload["text"]
    assert "Hike" not in n.payload["text"]
    assert "habits" not in n.payload  # no buttons in the morning


async def test_morning_plan_without_habits_has_no_habits_section(client, sessions, linked):
    await _settings(client, linked, evening_summary=False)

    assert await _run(sessions, _digests(_utc(7, 7, 0))) == 1

    [n] = await _stored(sessions, reminders.MORNING_PLAN)
    assert "Habits" not in n.payload["text"]


async def test_morning_plan_fits_with_long_tasks_and_habits(client, sessions, linked):
    for i in range(25):
        await _task(client, linked, timedelta(hours=-1 - i), title=f"{i:02d} " + "t" * 97)
    for i in range(40):
        await _habit(client, linked, f"{i:02d} " + "h" * 97)

    async with sessions() as s:
        text = await bot.morning_plan_text(s, linked["id"], datetime.now(KYIV).date())

    assert "<b>🔁 Habits</b>" in text
    assert bot._visible_len(text) <= bot.MAX_REPLY


async def test_evening_summary_lists_unmarked_habits_with_buttons(client, sessions, linked):
    read = await _habit(client, linked, "Read")
    water = await _habit(client, linked, "Water")
    r = await client.post(
        f"{HABITS}/{read}/logs", params={"log_date": "2026-12-07"}, headers=linked["headers"]
    )
    assert r.status_code == 201, r.text

    assert await _run(sessions, _digests(_utc(7, 16, 0))) == 1  # 18:00 Monday in Kyiv

    [n] = await _stored(sessions, reminders.EVENING_SUMMARY)
    assert "<b>🔁 Habits not marked (1)</b>\n⬜ Water" in n.payload["text"]
    assert "Read" not in n.payload["text"]
    assert n.payload["habits"] == [{"id": water, "name": "Water", "count": 0, "target": 1}]
    markup = bot.reminder_markup(reminders.EVENING_SUMMARY, n.payload, _utc(7, 16, 0))
    assert markup is not None
    assert [(b.text, b.callback_data) for row in markup.inline_keyboard for b in row] == [
        ("⬜ Water", f"hab:{water}:20261207:k")
    ]


# --- #201: the habit reminder -------------------------------------------------


async def test_habit_reminder_at_the_chosen_time(client, sessions, linked):
    await _settings(client, linked, morning_plan=False, evening_summary=False)
    water = await _habit(client, linked, "Water")

    assert await _run(sessions, _digests(_utc(7, 17, 59))) == 0  # 19:59 in Kyiv
    assert await _run(sessions, _digests(_utc(7, 18, 0))) == 1  # 20:00
    assert await _run(sessions, _digests(_utc(7, 18, 1))) == 0

    [n] = await _stored(sessions, reminders.HABIT_REMINDER)
    assert n.dedup_key == "habit_reminder:2026-12-07"
    assert n.payload["text"] == "<b>🔁 Habits left for today (1)</b>\n⬜ Water"
    assert n.payload["parse_mode"] == "HTML"
    assert n.payload["habits"] == [{"id": water, "name": "Water", "count": 0, "target": 1}]
    markup = bot.reminder_markup(reminders.HABIT_REMINDER, n.payload, _utc(7, 18, 0))
    assert markup is not None
    assert [b.callback_data for row in markup.inline_keyboard for b in row] == [
        f"hab:{water}:20261207:k"
    ]


async def test_habit_reminder_at_another_time(client, sessions, linked):
    await _settings(
        client, linked, morning_plan=False, evening_summary=False, habit_reminder_time="07:30"
    )
    await _habit(client, linked, "Water")

    assert await _run(sessions, _digests(_utc(7, 18, 0))) == 0
    assert await _run(sessions, _digests(_utc(7, 5, 30))) == 1  # 07:30 in Kyiv


async def test_habit_reminder_every_day_not_only_work_days(client, sessions, linked):
    await _habit(client, linked, "Water")

    assert await _run(sessions, _digests(_utc(13, 18, 0))) == 1  # Sunday
    assert await _keys(sessions, reminders.HABIT_REMINDER) == ["habit_reminder:2026-12-13"]


async def test_no_habit_reminder_when_all_marked_or_none_due(client, sessions, linked):
    read = await _habit(client, linked, "Read")
    await _habit(client, linked, "Hike", frequency_type="weekdays", frequency_value=WEEKENDS)
    r = await client.post(
        f"{HABITS}/{read}/logs", params={"log_date": "2026-12-07"}, headers=linked["headers"]
    )
    assert r.status_code == 201, r.text

    assert await _run(sessions, _digests(_utc(7, 18, 0))) == 0  # Monday: Hike is not due
    assert await _keys(sessions, reminders.HABIT_REMINDER) == []


async def test_no_habit_reminder_without_habits(client, sessions, linked):
    assert await _run(sessions, _digests(_utc(7, 18, 0))) == 0


async def test_no_habit_reminder_when_switched_off(client, sessions, linked):
    await _settings(client, linked, remind_habits=False)
    await _habit(client, linked, "Water")

    assert await _run(sessions, _digests(_utc(7, 18, 0))) == 0


async def test_no_habit_reminder_when_not_linked(client, sessions, user):
    await _habit(client, user, "Water")

    assert await _run(sessions, _digests(_utc(7, 18, 0))) == 0


async def test_habit_reminder_late_within_grace_after_midnight_is_for_its_day(
    client, sessions, linked
):
    await _settings(
        client, linked, morning_plan=False, evening_summary=False, habit_reminder_time="23:30"
    )
    await _habit(client, linked, "Water")

    assert await _run(sessions, _digests(_utc(7, 22, 31))) == 0  # 00:31 Tuesday: too late
    assert await _run(sessions, _digests(_utc(7, 22, 10))) == 1  # 00:10 Tuesday
    assert await _keys(sessions, reminders.HABIT_REMINDER) == ["habit_reminder:2026-12-07"]
    # Review of #278 (#279): sent on Tuesday, it is not about "today".
    [n] = await _stored(sessions, reminders.HABIT_REMINDER)
    assert n.payload["text"] == "<b>🔁 Habits left for Mon 7 Dec (1)</b>\n⬜ Water"


async def test_weekly_habit_with_its_week_done_is_not_reminded(client, sessions, linked):
    gym = await _habit(client, linked, "Gym", frequency_type="weekly_count", frequency_value=2)
    for day in ("2026-12-07", "2026-12-08"):  # Monday, Tuesday: 2 of 2 this week
        r = await client.post(
            f"{HABITS}/{gym}/logs", params={"log_date": day}, headers=linked["headers"]
        )
        assert r.status_code == 201, r.text

    # Wednesday: the evening summary (18:00) and the habit reminder (20:00).
    assert await _run(sessions, _digests(_utc(9, 16, 0))) == 1
    assert await _run(sessions, _digests(_utc(9, 18, 0))) == 0

    [summary] = await _stored(sessions, reminders.EVENING_SUMMARY)
    assert "Gym" not in summary.payload["text"]
    assert summary.payload["habits"] == []
    assert await _keys(sessions, reminders.HABIT_REMINDER) == []


async def test_weekly_habit_short_of_its_week_is_reminded(client, sessions, linked):
    gym = await _habit(client, linked, "Gym", frequency_type="weekly_count", frequency_value=2)
    r = await client.post(
        f"{HABITS}/{gym}/logs", params={"log_date": "2026-12-07"}, headers=linked["headers"]
    )
    assert r.status_code == 201, r.text

    assert await _run(sessions, _digests(_utc(9, 18, 0))) == 1  # Wednesday, 1 of 2


# --- #279: review follow-ups of #278 ------------------------------------------


async def test_habit_reminder_with_nothing_to_send_does_not_recount_habits(
    client, sessions, linked, monkeypatch
):
    """Every habit is marked: for each minute of the grace, nothing is stored,
    and the habits are not loaded and counted again each time."""
    from app.modules.habits import service as habits_service

    await _settings(client, linked, morning_plan=False, evening_summary=False)
    read = await _habit(client, linked, "Read")
    r = await client.post(
        f"{HABITS}/{read}/logs", params={"log_date": "2026-12-07"}, headers=linked["headers"]
    )
    assert r.status_code == 201, r.text
    calls = 0
    real = habits_service.habits_for_day

    async def counted(*args, **kwargs):
        nonlocal calls
        calls += 1
        return await real(*args, **kwargs)

    monkeypatch.setattr(habits_service, "habits_for_day", counted)

    for minute in range(3):  # 20:00, 20:01, 20:02 in Kyiv
        assert await _run(sessions, _digests(_utc(7, 18, minute))) == 0
    assert calls == 0
    assert await _keys(sessions, reminders.HABIT_REMINDER) == []


async def test_digest_counts_its_habits_once(client, sessions, linked, monkeypatch):
    """The text and the buttons of a digest come from one list of habits."""
    from app.modules.habits import service as habits_service

    await _settings(client, linked, morning_plan=False, remind_habits=False)
    await _habit(client, linked, "Water")
    calls = 0
    real = habits_service.habits_for_day

    async def counted(*args, **kwargs):
        nonlocal calls
        calls += 1
        return await real(*args, **kwargs)

    monkeypatch.setattr(habits_service, "habits_for_day", counted)

    assert await _run(sessions, _digests(_utc(7, 16, 0))) == 1  # the evening summary

    [n] = await _stored(sessions, reminders.EVENING_SUMMARY)
    assert "⬜ Water" in n.payload["text"]
    assert [h["name"] for h in n.payload["habits"]] == ["Water"]
    assert calls == 1


@pytest.mark.parametrize(
    "case, due",
    [
        ("none", False),
        ("marked", False),
        ("partly marked", True),
        ("not due that weekday", False),
        ("due that weekday", True),
        ("weekly, week done", False),
        ("weekly, week short", True),
        ("weekly, last week done", True),
        ("archived", False),
        ("another user's", False),
    ],
)
async def test_any_unmarked_agrees_with_unmarked_for_day(
    client, sessions, linked, other_user, case, due
):
    """The cheap check before a habit reminder never misses a habit that
    unmarked_for_day lists, nor finds one it does not."""
    from app.modules.habits import service as habits_service

    monday = date(2026, 12, 7)

    async def log(user, habit_id: int, day: date, times: int = 1) -> None:
        for _ in range(times):
            r = await client.post(
                f"{HABITS}/{habit_id}/logs",
                params={"log_date": day.isoformat()},
                headers=user["headers"],
            )
            assert r.status_code == 201, r.text

    if case == "marked":
        await log(linked, await _habit(client, linked, "Read"), monday)
    elif case == "partly marked":
        await log(linked, await _habit(client, linked, "Water", target=3), monday, times=2)
    elif case == "not due that weekday":
        await _habit(client, linked, "Hike", frequency_type="weekdays", frequency_value=WEEKENDS)
    elif case == "due that weekday":
        await _habit(client, linked, "Gym", frequency_type="weekdays", frequency_value=0b1)
    elif case.startswith("weekly"):
        gym = await _habit(client, linked, "Gym", frequency_type="weekly_count", frequency_value=2)
        week = monday - timedelta(days=7) if case == "weekly, last week done" else monday
        await log(linked, gym, week + timedelta(days=2))
        if case != "weekly, week short":
            await log(linked, gym, week + timedelta(days=3))
    elif case == "archived":
        read = await _habit(client, linked, "Read")
        r = await client.patch(
            f"{HABITS}/{read}", json={"archived": True}, headers=linked["headers"]
        )
        assert r.status_code == 200, r.text
    elif case == "another user's":
        await _habit(client, other_user, "Read")
    # Friday for this week's marks on Wednesday and Thursday.
    day = (
        monday + timedelta(days=4)
        if case in ("weekly, week done", "weekly, week short")
        else monday
    )

    async with sessions() as s:
        listed = await habits_service.unmarked_for_day(s, linked["id"], day)
        assert await habits_service.any_unmarked(s, linked["id"], day) is due
    assert bool(listed) is due
