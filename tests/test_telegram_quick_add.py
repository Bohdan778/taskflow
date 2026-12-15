"""Quick add (#203): a plain or forwarded message becomes a task draft, and
the task is created only once Create is pressed."""

import asyncio
from datetime import UTC, datetime
from zoneinfo import ZoneInfo

import pytest
from aiogram.methods import EditMessageText, SetMessageReaction
from aiogram.types import ReactionTypeEmoji
from sqlalchemy import func, select, text
from sqlalchemy.ext.asyncio import async_sessionmaker

from app.modules.tasks.models import Task, TaskStatus
from app.modules.telegram import bot, service
from app.modules.telegram.add_command import AddCommandError
from app.modules.telegram.models import TaskDraft, TelegramAccount
from app.modules.telegram.quick_add import QuickDraft, draft_from_text
from app.modules.users.models import UserSettings
from tests.telegram_fake import FakeTelegram, callback_update, feed, message_update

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


# --- in the bot ----------------------------------------------------------------


@pytest.fixture
async def linked(sessions, client, user):
    """The user, in Kyiv, linked to the Telegram user 777 (the fake's default)."""
    r = await client.patch(
        "/api/v1/users/me/settings", json={"timezone": "Europe/Kyiv"}, headers=user["headers"]
    )
    assert r.status_code == 200, r.text
    async with sessions() as s:
        s.add(TelegramAccount(user_id=user["id"], telegram_user_id=777, chat_id=777))
        await s.commit()
    return user


def _buttons(telegram: FakeTelegram) -> list[list[tuple[str, str | None]]]:
    markup = telegram.sent()[0].reply_markup
    return [[(b.text, b.callback_data) for b in row] for row in markup.inline_keyboard]


async def _draft_id(sessions) -> int:
    async with sessions() as s:
        return await s.scalar(select(TaskDraft.id))


async def _drafted(sessions, text_: str | None = "Write report", **kwargs) -> int:
    await feed(sessions, message_update(text_, **kwargs))
    return await _draft_id(sessions)


def _edits(telegram: FakeTelegram) -> list[str]:
    return [c.text for c in telegram.calls if isinstance(c, EditMessageText)]


async def test_text_gets_a_draft_and_creates_nothing(sessions, linked):
    telegram = await feed(sessions, message_update("Write report !1 tomorrow 18:00"))

    [reply] = telegram.sent()
    assert "<b>Write report</b>" in reply.text
    assert "P1 · due" in reply.text
    draft_id = await _draft_id(sessions)
    assert _buttons(telegram) == [
        [("✅ Create", f"qd:{draft_id}:c"), ("Cancel", f"qd:{draft_id}:x")]
    ]
    assert reply.reply_parameters.message_id == 1
    assert await _count(sessions, Task) == 0


async def test_forwarded_message_gets_a_draft(sessions, linked):
    telegram = await feed(sessions, message_update("Standup notes\nline 2", forwarded=True))

    [reply] = telegram.sent()
    assert "<b>Standup notes</b>" in reply.text
    assert "with a description" in reply.text


async def test_caption_gets_a_draft(sessions, linked):
    telegram = await feed(sessions, message_update(None, caption="Receipt"))

    assert "<b>Receipt</b>" in telegram.sent()[0].text
    assert await _count(sessions, TaskDraft) == 1


async def test_create_makes_the_task_reacts_and_edits_the_draft(sessions, linked):
    draft_id = await _drafted(sessions)

    telegram = await feed(sessions, callback_update(f"qd:{draft_id}:c"))

    async with sessions() as s:
        assert list(await s.scalars(select(Task.title))) == ["Write report"]
    [reaction] = [c for c in telegram.calls if isinstance(c, SetMessageReaction)]
    assert (reaction.chat_id, reaction.message_id) == (777, 1)
    assert reaction.reaction == [ReactionTypeEmoji(emoji="👍")]
    [edit] = _edits(telegram)
    assert edit.startswith("✅ Created: <b>Write report</b>")
    assert telegram.answered()[0].text == "Created"


async def test_second_create_makes_no_duplicate(sessions, linked):
    draft_id = await _drafted(sessions)
    await feed(sessions, callback_update(f"qd:{draft_id}:c"))

    telegram = await feed(sessions, callback_update(f"qd:{draft_id}:c"))

    assert await _count(sessions, Task) == 1
    assert telegram.answered()[0].text == bot.DRAFT_GONE
    assert _edits(telegram) == []


async def test_cancel_creates_nothing(sessions, linked):
    draft_id = await _drafted(sessions)

    telegram = await feed(sessions, callback_update(f"qd:{draft_id}:x"))

    assert _edits(telegram) == [bot.CANCELLED]
    telegram = await feed(sessions, callback_update(f"qd:{draft_id}:c"))
    assert telegram.answered()[0].text == bot.DRAFT_GONE
    assert await _count(sessions, Task) == 0


async def test_a_failed_reaction_still_creates(sessions, linked):
    draft_id = await _drafted(sessions)

    telegram = await feed(
        sessions, callback_update(f"qd:{draft_id}:c"), FakeTelegram(fail_reactions=True)
    )

    assert await _count(sessions, Task) == 1
    assert _edits(telegram)[0].startswith("✅ Created:")


async def test_bad_date_in_text_replies_the_parser_error(sessions, linked):
    telegram = await feed(sessions, message_update("Pay rent 31.02"))

    assert "31.02" in telegram.sent()[0].text
    assert await _count(sessions, TaskDraft) == 0


async def test_draft_escapes_html(sessions, linked):
    telegram = await feed(sessions, message_update("<b>x</b> & y"))

    assert "&lt;b&gt;x&lt;/b&gt; &amp; y" in telegram.sent()[0].text


async def test_group_text_is_ignored(sessions, linked):
    telegram = await feed(sessions, message_update("Write report", chat_type="group"))

    assert telegram.sent() == []
    assert await _count(sessions, TaskDraft) == 0


async def test_text_needs_a_linked_account(sessions, user):
    telegram = await feed(sessions, message_update("Write report"))

    assert [m.text for m in telegram.sent()] == [bot.NOT_LINKED]
    assert await _count(sessions, TaskDraft) == 0


async def test_a_draft_older_than_a_week_is_gone(sessions, linked):
    draft_id = await _drafted(sessions)
    async with sessions() as s:
        await s.execute(
            text("UPDATE telegram_task_drafts SET created_at = now() - interval '8 days'")
        )
        await s.commit()

    telegram = await feed(sessions, callback_update(f"qd:{draft_id}:c"))

    assert telegram.answered()[0].text == bot.DRAFT_GONE
    assert await _count(sessions, Task) == 0


async def test_an_album_gets_one_draft_and_no_unknown(sessions, linked):
    """In an album only one photo carries the caption: the others are part
    of the same message, not commands the bot does not know."""
    captioned = await feed(sessions, message_update(None, caption="Receipts", media_group_id="g1"))
    other = await feed(sessions, message_update(None, media_group_id="g1"))

    assert "<b>Receipts</b>" in captioned.sent()[0].text
    assert other.sent() == []


# --- review follow-ups of #289 (#290) ------------------------------------------


@pytest.mark.parametrize("data", ["qd:2147483647:c", "qd:2147483648:c", "qd:9999999999:x"])
async def test_a_forged_id_beyond_int4_is_a_gone_draft(sessions, linked, data):
    """telegram_task_drafts.id is a 4-byte integer: a larger id in a forged
    button is no draft, not "Something went wrong"; the largest one reaches
    the database and is no draft either."""
    telegram = await feed(sessions, callback_update(data))

    assert [a.text for a in telegram.answered()] == [bot.DRAFT_GONE]
    assert telegram.sent() == []
    assert _edits(telegram) == []


async def test_a_forged_id_of_more_digits_is_no_button_of_ours(sessions, linked):
    telegram = await feed(sessions, callback_update("qd:99999999999:c"))

    assert [a.text for a in telegram.answered()] == [None]
    assert telegram.sent() == []


async def test_forwarded_text_starting_with_a_slash_gets_a_draft(sessions, linked):
    """Someone else's text is no command to the bot, even when it starts with /."""
    telegram = await feed(sessions, message_update("/var/log fills the disk", forwarded=True))

    [reply] = telegram.sent()
    assert "<b>/var/log fills the disk</b>" in reply.text
    assert await _count(sessions, TaskDraft) == 1


@pytest.mark.parametrize("text_", ["/tasks are piling up", "/add Call Bob", "/help"])
async def test_forwarded_text_starting_with_a_command_gets_a_draft(sessions, linked, text_):
    """A forwarded text that starts with one of the bot's own commands is
    someone else's text too: a draft, not that command."""
    telegram = await feed(sessions, message_update(text_, forwarded=True))

    [reply] = telegram.sent()
    assert f"<b>{text_}</b>" in reply.text
    assert await _count(sessions, TaskDraft) == 1
    assert await _count(sessions, Task) == 0


async def test_forwarded_done_leaves_the_task_open(sessions, linked, client):
    r = await client.post("/api/v1/tasks", json={"title": "Ship"}, headers=linked["headers"])
    assert r.status_code == 200, r.text
    task_id = r.json()["id"]

    await feed(sessions, message_update(f"/done {task_id}", forwarded=True))

    async with sessions() as s:
        task = await s.get(Task, task_id)
        assert task is not None and task.status is TaskStatus.TODO


async def test_own_text_starting_with_a_slash_is_still_an_unknown_command(sessions, linked):
    telegram = await feed(sessions, message_update("/var/log fills the disk"))

    assert [m.text for m in telegram.sent()] == [bot.UNKNOWN]
    assert await _count(sessions, TaskDraft) == 0


async def test_create_commits_the_settings_it_reads(sessions, linked):
    """The timezone for the reply is read before the commit: a settings row
    that get_settings creates is stored, not left uncommitted."""
    draft_id = await _drafted(sessions)
    async with sessions() as s:
        await s.execute(text("DELETE FROM user_settings"))
        await s.commit()

    telegram = await feed(sessions, callback_update(f"qd:{draft_id}:c"))

    assert telegram.answered()[0].text == "Created"
    assert await _count(sessions, UserSettings) == 1
