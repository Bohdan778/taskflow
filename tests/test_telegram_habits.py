"""Habits in the Telegram bot (#201): /habits with one-tap marks and streaks,
the last 7 days, habits in the digests. The habits' clock is fixed at
Sunday 15 March 2026, 12:00 in Kyiv."""

from datetime import UTC, date, datetime, timedelta

import pytest
from aiogram.methods import EditMessageReplyMarkup, EditMessageText
from aiogram.types import InlineKeyboardButton, InlineKeyboardMarkup
from sqlalchemy import select, text
from sqlalchemy.ext.asyncio import async_sessionmaker

from app.modules.habits.models import HabitLog
from app.modules.telegram import bot, service
from tests.habit_helpers import freeze_clock, mark, set_timezone
from tests.telegram_fake import FakeTelegram, callback_update, feed, message_update

TELEGRAM_ID = 4242
NOW = datetime(2026, 3, 15, 10, 0, tzinfo=UTC)  # Sunday, 12:00 in Kyiv
TODAY = date(2026, 3, 15)
DAY = "20260315"
URL = "/api/v1/habits"
WEEKDAYS = 0b0011111  # Monday to Friday


@pytest.fixture
def sessions(db_engine):
    return async_sessionmaker(db_engine, expire_on_commit=False)


@pytest.fixture
async def linked(monkeypatch, sessions, client, user):
    freeze_clock(monkeypatch, NOW)
    await set_timezone(client, user["headers"], "Europe/Kyiv")
    async with sessions() as s:
        token, _ = await service.create_link_token(s, user["id"], token_version=0)
        await service.link_account(
            s, token, telegram_user_id=TELEGRAM_ID, chat_id=TELEGRAM_ID, username=None
        )
        await s.commit()
    return user


async def _habit(client, user, name: str, **fields) -> int:
    r = await client.post(URL, json={"name": name, **fields}, headers=user["headers"])
    assert r.status_code == 201, r.text
    return r.json()["id"]


async def _mark(client, user, habit_id: int, day: date = TODAY, times: int = 1) -> None:
    for _ in range(times):
        r = await mark(client, user["headers"], habit_id, day.isoformat())
        assert r.status_code == 201, r.text


def _buttons(markup: InlineKeyboardMarkup | None) -> list[tuple[str, str]]:
    assert markup is not None
    return [(b.text, b.callback_data or "") for row in markup.inline_keyboard for b in row]


def _edits(telegram: FakeTelegram) -> list[EditMessageText]:
    return [c for c in telegram.calls if isinstance(c, EditMessageText)]


async def _press(sessions, data: str) -> FakeTelegram:
    return await feed(sessions, callback_update(data, user_id=TELEGRAM_ID))


async def _days(sessions, habit_id: int) -> dict[date, int]:
    async with sessions() as s:
        rows = await s.execute(
            select(HabitLog.log_date, HabitLog.count).where(HabitLog.habit_id == habit_id)
        )
        return {day: count for day, count in rows}


async def test_habits_lists_todays_habits_with_streaks_and_buttons(sessions, client, linked):
    read = await _habit(client, linked, "Read")
    water = await _habit(client, linked, "Water")
    for back in range(5):
        await _mark(client, linked, read, TODAY - timedelta(days=back))

    telegram = await feed(sessions, message_update("/habits", user_id=TELEGRAM_ID))

    [sent] = telegram.sent()
    assert sent.parse_mode == bot.HTML
    assert "<b>🔁 Habits, Sun 15 Mar</b>" in sent.text
    assert "✅ Read · 🔥 5 days" in sent.text
    assert "⬜ Water" in sent.text
    assert _buttons(sent.reply_markup) == [
        ("✅ Read", f"hab:{read}:{DAY}:l"),
        ("⬜ Water", f"hab:{water}:{DAY}:l"),
        ("📅 Week", "habv:w"),
    ]


async def test_tapping_a_habit_marks_it_and_redraws_the_list(sessions, client, linked):
    read = await _habit(client, linked, "Read")

    telegram = await _press(sessions, f"hab:{read}:{DAY}:l")

    assert await _days(sessions, read) == {TODAY: 1}
    [edit] = _edits(telegram)
    assert edit.message_id == 5
    assert "✅ Read" in edit.text
    assert ("✅ Read", f"hab:{read}:{DAY}:l") in _buttons(edit.reply_markup)
    assert [a.text for a in telegram.answered()] == ["✓ Read"]
    assert telegram.sent() == []


async def test_tapping_again_unmarks(sessions, client, linked):
    read = await _habit(client, linked, "Read")
    await _mark(client, linked, read)

    telegram = await _press(sessions, f"hab:{read}:{DAY}:l")

    assert await _days(sessions, read) == {}
    [edit] = _edits(telegram)
    assert "⬜ Read" in edit.text
    assert [a.text for a in telegram.answered()] == ["Unmarked: Read"]


async def test_quantity_habit_counts_up_to_the_target(sessions, client, linked):
    water = await _habit(client, linked, "Water", target=2)

    labels = []
    for _ in range(2):
        telegram = await _press(sessions, f"hab:{water}:{DAY}:l")
        [edit] = _edits(telegram)
        labels.append(_buttons(edit.reply_markup)[0][0])

    assert labels == ["⬜ Water 1/2", "✅ Water 2/2"]
    assert [a.text for a in telegram.answered()] == ["✓ Water"]


async def test_habits_not_due_today_are_listed_without_buttons(sessions, client, linked):
    await _habit(client, linked, "Swim", frequency_type="weekdays", frequency_value=WEEKDAYS)
    read = await _habit(client, linked, "Read")

    telegram = await feed(sessions, message_update("/habits", user_id=TELEGRAM_ID))

    [sent] = telegram.sent()
    assert "<i>Not today: Swim</i>" in sent.text
    assert [text for text, _ in _buttons(sent.reply_markup)] == ["⬜ Read", "📅 Week"]
    assert _buttons(sent.reply_markup)[0][1] == f"hab:{read}:{DAY}:l"


async def test_weekly_count_habit_shows_its_week(sessions, client, linked):
    await _habit(client, linked, "Gym", frequency_type="weekly_count", frequency_value=3)
    gym = (await client.get(URL, headers=linked["headers"])).json()[0]["id"]
    await _mark(client, linked, gym, TODAY - timedelta(days=1))
    await _mark(client, linked, gym, TODAY - timedelta(days=2))

    telegram = await feed(sessions, message_update("/habits", user_id=TELEGRAM_ID))

    assert "⬜ Gym · 2/3 this week" in telegram.sent()[0].text


async def test_tap_on_a_deleted_habit_explains_and_redraws(sessions, client, linked):
    read = await _habit(client, linked, "Read")
    await _habit(client, linked, "Water")
    r = await client.delete(f"{URL}/{read}", headers=linked["headers"])
    assert r.status_code == 204, r.text

    telegram = await _press(sessions, f"hab:{read}:{DAY}:l")

    assert [a.text for a in telegram.answered()] == ["This habit no longer exists."]
    [edit] = _edits(telegram)
    assert "Read" not in edit.text
    assert "Water" in edit.text
    assert telegram.sent() == []  # no "Something went wrong"


async def test_tap_on_an_archived_habit_explains_and_redraws(sessions, client, linked):
    read = await _habit(client, linked, "Read")
    r = await client.patch(f"{URL}/{read}", json={"archived": True}, headers=linked["headers"])
    assert r.status_code == 200, r.text

    telegram = await _press(sessions, f"hab:{read}:{DAY}:l")

    assert [a.text for a in telegram.answered()] == ["This habit is archived."]
    assert await _days(sessions, read) == {}
    [edit] = _edits(telegram)
    assert edit.text == bot.NO_HABITS
    assert telegram.sent() == []


async def test_tap_with_a_forged_huge_id_explains(sessions, linked):
    telegram = await _press(sessions, f"hab:9999999999:{DAY}:l")

    assert [a.text for a in telegram.answered()] == ["This habit no longer exists."]
    assert telegram.sent() == []


async def test_tap_with_a_forged_day_does_nothing(sessions, client, linked):
    read = await _habit(client, linked, "Read")

    telegram = await _press(sessions, f"hab:{read}:20261399:l")

    assert await _days(sessions, read) == {}
    assert _edits(telegram) == []
    assert telegram.sent() == []


async def test_tap_on_yesterdays_list_marks_yesterday(sessions, client, linked):
    read = await _habit(client, linked, "Read")

    telegram = await _press(sessions, f"hab:{read}:20260314:l")

    assert await _days(sessions, read) == {date(2026, 3, 14): 1}
    [edit] = _edits(telegram)
    assert "<b>🔁 Habits, Sat 14 Mar</b>" in edit.text


async def test_habits_reply_fits_with_many_long_habits(sessions, client, linked):
    for i in range(60):
        await _habit(client, linked, f"{i:02d} " + "x" * 97)

    async with sessions() as s:
        reply = await bot.habits_reply(s, linked["id"])

    assert bot._visible_len(reply.text) <= bot.MAX_REPLY
    assert "more in TaskFlow" in reply.text
    buttons = _buttons(reply.markup)
    assert len(buttons) <= bot.MAX_HABIT_BUTTONS + 1
    assert buttons[-1] == ("📅 Week", "habv:w")


async def test_habits_without_any(sessions, linked):
    telegram = await feed(sessions, message_update("/habits", user_id=TELEGRAM_ID))

    [sent] = telegram.sent()
    assert sent.text == bot.NO_HABITS
    assert sent.reply_markup is None


async def test_habits_not_linked(sessions, user):
    telegram = await feed(sessions, message_update("/habits", user_id=TELEGRAM_ID))

    assert telegram.sent()[0].text == bot.NOT_LINKED


async def test_tap_not_linked(sessions, user):
    telegram = await _press(sessions, f"hab:1:{DAY}:l")

    assert [a.text for a in telegram.answered()] == [bot.NOT_LINKED]
    assert _edits(telegram) == []


async def test_habits_in_commands_and_help():
    assert "habits" in [c.command for c in bot.COMMANDS]
    assert "/habits" in bot.HELP


# --- the last 7 days ---------------------------------------------------------


async def _week(sessions, user) -> str:
    async with sessions() as s:
        return (await bot.habits_week_reply(s, user["id"])).text


async def _created(sessions, day: date, habit_id: int | None = None) -> None:
    """Make the habit (every habit if None) created at noon of `day` in Kyiv:
    the clock is fixed in March, while the database stamps today (#279)."""
    async with sessions() as s:
        await s.execute(
            text(
                "UPDATE habits SET created_at = :at"
                + ("" if habit_id is None else " WHERE id = :id")
            ),
            {"at": datetime(day.year, day.month, day.day, 10, 0, tzinfo=UTC), "id": habit_id},
        )
        await s.commit()


async def test_week_view_marks_the_last_seven_days(sessions, client, linked):
    read = await _habit(client, linked, "Read")
    await _mark(client, linked, read)
    await _mark(client, linked, read, TODAY - timedelta(days=2))
    await _created(sessions, date(2026, 1, 1))

    week = await _week(sessions, linked)

    assert "<b>📅 Habits, last 7 days</b>" in week
    assert "<code>Mo Tu We Th Fr Sa Su</code>" in week  # Monday 9 to Sunday 15 March
    assert "⬜⬜⬜⬜✅⬜✅  Read · 🔥 1 day" in week


async def test_week_view_shows_days_off_for_weekday_habits(sessions, client, linked):
    await _habit(client, linked, "Swim", frequency_type="weekdays", frequency_value=WEEKDAYS)
    await _created(sessions, date(2026, 1, 1))

    assert "⬜⬜⬜⬜⬜▫️▫️  Swim" in await _week(sessions, linked)


async def test_week_view_quantity_day_counts_only_at_target(sessions, client, linked):
    water = await _habit(client, linked, "Water", target=3)
    await _mark(client, linked, water, times=2)
    await _mark(client, linked, water, TODAY - timedelta(days=1), times=3)
    await _created(sessions, date(2026, 1, 1))

    assert "⬜⬜⬜⬜⬜✅⬜  Water" in await _week(sessions, linked)


async def test_week_view_days_before_the_habit_are_not_missed(sessions, client, linked):
    """Review of #278 (#279): a day before the habit existed is no miss."""
    read = await _habit(client, linked, "Read")
    await _mark(client, linked, read)
    await _created(sessions, TODAY - timedelta(days=2), read)  # Friday 13 March

    assert "▫️▫️▫️▫️⬜⬜✅  Read" in await _week(sessions, linked)


async def test_week_view_counts_from_a_mark_made_before_the_habit(sessions, client, linked):
    """#279: as in History, a habit's days start at its first mark when that
    is earlier than the habit: a later day without a mark is a miss."""
    read = await _habit(client, linked, "Read")
    await _mark(client, linked, read, TODAY - timedelta(days=4))  # Wednesday 11 March
    await _created(sessions, TODAY - timedelta(days=2), read)  # Friday 13 March

    assert "▫️▫️✅⬜⬜⬜⬜  Read" in await _week(sessions, linked)


async def test_week_view_of_a_weekly_habit_counts_its_week(sessions, client, linked):
    """#279: an "N times a week" habit is due on no day in particular: a day
    without a mark is no miss, and the week shows its count instead."""
    gym = await _habit(client, linked, "Gym", frequency_type="weekly_count", frequency_value=3)
    await _created(sessions, date(2026, 1, 1))
    await _mark(client, linked, gym, TODAY - timedelta(days=2))
    await _mark(client, linked, gym, TODAY - timedelta(days=1))

    assert "▫️▫️▫️▫️✅✅▫️  Gym · 2/3 this week" in await _week(sessions, linked)


async def test_week_button_switches_and_back(sessions, client, linked):
    await _habit(client, linked, "Read")

    telegram = await _press(sessions, "habv:w")
    [edit] = _edits(telegram)
    assert "📅 Habits, last 7 days" in edit.text
    assert _buttons(edit.reply_markup) == [("← Today", "habv:l")]

    telegram = await _press(sessions, "habv:l")
    [edit] = _edits(telegram)
    assert "🔁 Habits, Sun 15 Mar" in edit.text


async def test_week_view_fits_with_many_long_habits(sessions, client, linked):
    for i in range(60):
        await _habit(client, linked, f"{i:02d} " + "x" * 97)

    assert bot._visible_len(await _week(sessions, linked)) <= bot.MAX_REPLY


# --- under a digest or a reminder: only the button changes ----------------------


def _keyboard(*buttons: tuple[str, str]) -> InlineKeyboardMarkup:
    return InlineKeyboardMarkup(
        inline_keyboard=[[InlineKeyboardButton(text=t, callback_data=d) for t, d in buttons]]
    )


def _markup_edits(telegram: FakeTelegram) -> list[EditMessageReplyMarkup]:
    return [c for c in telegram.calls if isinstance(c, EditMessageReplyMarkup)]


async def test_tap_under_a_summary_changes_only_that_button(sessions, client, linked):
    read = await _habit(client, linked, "Read")
    water = await _habit(client, linked, "Water", target=2)
    keyboard = _keyboard(
        ("⬜ Read", f"hab:{read}:{DAY}:k"), ("⬜ Water 0/2", f"hab:{water}:{DAY}:k")
    )

    telegram = await feed(
        sessions, callback_update(f"hab:{water}:{DAY}:k", user_id=TELEGRAM_ID, markup=keyboard)
    )

    assert await _days(sessions, water) == {TODAY: 1}
    assert _edits(telegram) == []  # the text stays
    [edit] = _markup_edits(telegram)
    assert edit.message_id == 5
    assert _buttons(edit.reply_markup) == [
        ("⬜ Read", f"hab:{read}:{DAY}:k"),
        ("⬜ Water 1/2", f"hab:{water}:{DAY}:k"),
    ]
    assert [a.text for a in telegram.answered()] == ["Water: 1/2"]


async def test_tap_under_a_summary_on_a_deleted_habit_drops_its_button(sessions, client, linked):
    read = await _habit(client, linked, "Read")
    water = await _habit(client, linked, "Water")
    keyboard = _keyboard(("⬜ Read", f"hab:{read}:{DAY}:k"), ("⬜ Water", f"hab:{water}:{DAY}:k"))
    r = await client.delete(f"{URL}/{read}", headers=linked["headers"])
    assert r.status_code == 204, r.text

    telegram = await feed(
        sessions, callback_update(f"hab:{read}:{DAY}:k", user_id=TELEGRAM_ID, markup=keyboard)
    )

    [edit] = _markup_edits(telegram)
    assert _buttons(edit.reply_markup) == [("⬜ Water", f"hab:{water}:{DAY}:k")]
    assert [a.text for a in telegram.answered()] == [bot.HABIT_GONE]
    assert telegram.sent() == []


async def test_summary_sent_after_midnight_marks_the_summed_day(sessions, client, linked):
    read = await _habit(client, linked, "Read")
    markup = bot.reminder_markup(
        "evening_summary",
        {
            "day": "2026-03-14",
            "habits": [{"id": read, "name": "Read", "count": 0, "target": 1}],
        },
        NOW,
    )
    [(_, data)] = _buttons(markup)
    assert data == f"hab:{read}:20260314:k"

    await feed(sessions, callback_update(data, user_id=TELEGRAM_ID, markup=markup))

    assert await _days(sessions, read) == {date(2026, 3, 14): 1}


async def test_tap_under_a_summary_redraws_every_button_from_the_database(sessions, client, linked):
    # Read was marked by a quick earlier tap whose edit has not reached this
    # message yet: the keyboard that comes with the press still says ⬜ Read.
    read = await _habit(client, linked, "Read")
    water = await _habit(client, linked, "Water")
    await _mark(client, linked, read)
    keyboard = _keyboard(("⬜ Read", f"hab:{read}:{DAY}:k"), ("⬜ Water", f"hab:{water}:{DAY}:k"))

    telegram = await feed(
        sessions, callback_update(f"hab:{water}:{DAY}:k", user_id=TELEGRAM_ID, markup=keyboard)
    )

    [edit] = _markup_edits(telegram)
    assert _buttons(edit.reply_markup) == [
        ("✅ Read", f"hab:{read}:{DAY}:k"),
        ("✅ Water", f"hab:{water}:{DAY}:k"),
    ]


# --- #279: a concurrent tap got there first ----------------------------------------


async def test_tap_after_a_concurrent_mark_says_already_marked(
    sessions, client, linked, monkeypatch
):
    """The other tap reached the target first: log_habit finds it marked."""
    from app.modules.habits import service as habits_service

    read = await _habit(client, linked, "Read")
    real = habits_service.log_habit

    async def marked_first(session, user_id, habit_id, day=None):
        await real(session, user_id, habit_id, day)  # the concurrent tap
        raise habits_service.AlreadyLogged(habit_id)

    monkeypatch.setattr(habits_service, "log_habit", marked_first)

    telegram = await _press(sessions, f"hab:{read}:{DAY}:l")

    assert [a.text for a in telegram.answered()] == ["Already marked: Read"]
    assert await _days(sessions, read) == {TODAY: 1}
    [edit] = _edits(telegram)
    assert "✅ Read" in edit.text
    assert _buttons(edit.reply_markup)[0] == ("✅ Read", f"hab:{read}:{DAY}:l")


async def test_tap_after_a_concurrent_unmark_says_not_marked(sessions, client, linked, monkeypatch):
    """The other tap took the last mark first: unlog_habit finds none."""
    from app.modules.habits import service as habits_service

    read = await _habit(client, linked, "Read")
    await _mark(client, linked, read)
    keyboard = _keyboard(("✅ Read", f"hab:{read}:{DAY}:k"))
    real = habits_service.unlog_habit

    async def unmarked_first(session, user_id, habit_id, day=None):
        await real(session, user_id, habit_id, day)  # the concurrent tap
        raise habits_service.MarkNotFound(habit_id)

    monkeypatch.setattr(habits_service, "unlog_habit", unmarked_first)

    telegram = await feed(
        sessions, callback_update(f"hab:{read}:{DAY}:k", user_id=TELEGRAM_ID, markup=keyboard)
    )

    assert [a.text for a in telegram.answered()] == ["Not marked: Read"]
    assert await _days(sessions, read) == {}
    [edit] = _markup_edits(telegram)
    assert _buttons(edit.reply_markup) == [("⬜ Read", f"hab:{read}:{DAY}:k")]
