"""Quick add (#203): a plain or forwarded message becomes a task draft, and
the task is created only once Create is pressed."""

import asyncio
from datetime import UTC, datetime
from zoneinfo import ZoneInfo

import pytest
from sqlalchemy import func, select, text
from sqlalchemy.ext.asyncio import async_sessionmaker

from app.modules.tasks.models import Task
from app.modules.telegram import service
from app.modules.telegram.add_command import AddCommandError
from app.modules.telegram.models import TaskDraft
from app.modules.telegram.quick_add import QuickDraft, draft_from_text

KYIV = ZoneInfo("Europe/Kyiv")
NOW = datetime(2026, 12, 14, 10, 0, tzinfo=KYIV)


# --- parsing a message into a draft --------------------------------------------


def test_plain_text_is_the_title():
    assert draft_from_text("Buy milk", NOW, forwarded=False) == QuickDraft(
        "Buy milk", None, 3, None
    )


def test_first_line_is_parsed_like_add():
    draft = draft_from_text("Write report !1 tomorrow 18:00", NOW, forwarded=False)
    assert draft.title == "Write report"
    assert draft.priority == 1
    assert draft.due_at == datetime(2026, 12, 15, 18, 0, tzinfo=KYIV)


def test_other_lines_are_the_description():
    draft = draft_from_text("Call Ann\n\nAbout the contract\nand the dates", NOW, forwarded=False)
    assert draft.title == "Call Ann"
    assert draft.description == "About the contract\nand the dates"


def test_long_first_line_is_cut_and_kept_in_the_description():
    draft = draft_from_text("x" * 250, NOW, forwarded=False)
    assert len(draft.title) == 200
    assert draft.title.endswith("…")
    assert draft.description == "x" * 250


def test_only_a_date_is_the_title():
    draft = draft_from_text("tomorrow 18:00", NOW, forwarded=False)
    assert draft.title == "tomorrow 18:00"
    assert draft.due_at is None
    assert draft.priority == 3


def test_bad_date_in_own_text_is_an_error():
    with pytest.raises(AddCommandError, match="31.02"):
        draft_from_text("Pay rent 31.02", NOW, forwarded=False)


def test_bad_date_in_forwarded_text_is_kept_as_text():
    draft = draft_from_text("Pay rent 31.02", NOW, forwarded=True)
    assert draft.title == "Pay rent 31.02"
    assert draft.due_at is None


def test_forwarded_text_is_parsed_too():
    draft = draft_from_text("Standup tomorrow 10:00\nZoom link", NOW, forwarded=True)
    assert draft.title == "Standup"
    assert draft.due_at == datetime(2026, 12, 15, 10, 0, tzinfo=KYIV)
    assert draft.description == "Zoom link"


# --- drafts in the database ----------------------------------------------------

DRAFT = QuickDraft(
    "Write report", "With the numbers", 1, datetime(2026, 12, 15, 18, 0, tzinfo=KYIV)
)


@pytest.fixture
def sessions(db_engine):
    return async_sessionmaker(db_engine, expire_on_commit=False)


async def _save(sessions, user_id: int, draft: QuickDraft = DRAFT) -> int:
    async with sessions() as s:
        saved = await service.save_draft(s, user_id, 777, 1, draft)
        await s.commit()
        return saved.id


async def _count(sessions, model) -> int:
    async with sessions() as s:
        return await s.scalar(select(func.count()).select_from(model)) or 0


async def test_create_from_draft_creates_the_task_once(sessions, user):
    draft_id = await _save(sessions, user["id"])

    async with sessions() as s:
        created = await service.create_from_draft(s, user["id"], draft_id)
        await s.commit()
    assert created is not None
    task, draft = created
    assert (task.title, task.description, task.priority) == ("Write report", "With the numbers", 1)
    assert task.due_at == datetime(2026, 12, 15, 16, 0, tzinfo=UTC)
    assert draft.source_message_id == 1

    async with sessions() as s:
        assert await service.create_from_draft(s, user["id"], draft_id) is None
    assert await _count(sessions, Task) == 1


async def test_drop_draft(sessions, user):
    draft_id = await _save(sessions, user["id"])

    async with sessions() as s:
        assert await service.drop_draft(s, user["id"], draft_id) is True
        await s.commit()
    async with sessions() as s:
        assert await service.create_from_draft(s, user["id"], draft_id) is None
        assert await service.drop_draft(s, user["id"], draft_id) is False
    assert await _count(sessions, Task) == 0


async def test_drafts_are_the_users_own(sessions, user, other_user):
    draft_id = await _save(sessions, user["id"])

    async with sessions() as s:
        assert await service.create_from_draft(s, other_user["id"], draft_id) is None
        assert await service.drop_draft(s, other_user["id"], draft_id) is False
        await s.commit()
    assert await _count(sessions, TaskDraft) == 1
    assert await _count(sessions, Task) == 0


async def test_old_drafts_are_dropped_when_a_new_one_is_saved(sessions, user, other_user):
    old = await _save(sessions, user["id"])
    others = await _save(sessions, other_user["id"])
    async with sessions() as s:
        await s.execute(
            text("UPDATE telegram_task_drafts SET created_at = now() - interval '8 days'")
        )
        await s.commit()

    new = await _save(sessions, user["id"])

    async with sessions() as s:
        ids = set(await s.scalars(select(TaskDraft.id)))
    assert ids == {others, new}
    assert old not in ids


async def _waiting_for_lock(db_engine) -> bool:
    async with db_engine.connect() as conn:
        return bool(await conn.scalar(text("SELECT count(*) FROM pg_locks WHERE NOT granted")))


async def test_concurrent_creates_make_one_task(sessions, db_engine, user):
    """Create pressed twice at once: the second waits for the first, then
    finds the draft gone."""
    draft_id = await _save(sessions, user["id"])

    async with sessions() as first, sessions() as second:
        assert await service.create_from_draft(first, user["id"], draft_id) is not None
        again = asyncio.create_task(service.create_from_draft(second, user["id"], draft_id))
        for _ in range(100):  # until the second waits on a lock the first holds
            if await _waiting_for_lock(db_engine):
                break
            await asyncio.sleep(0.05)
        else:
            pytest.fail("the second create did not wait for the first")
        await first.commit()
        assert await again is None
        await second.commit()

    assert await _count(sessions, Task) == 1
