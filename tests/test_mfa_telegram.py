"""Confirming a login in Telegram (#391), the second way past the second step
of #210: the login page asks for a message, the bot's buttons answer it, and
the page's next question about the login gets the token."""

import asyncio
from datetime import timedelta

import pytest
from aiogram import Bot
from aiogram.exceptions import TelegramForbiddenError, TelegramNetworkError
from aiogram.methods import EditMessageReplyMarkup, EditMessageText
from sqlalchemy import func, select, update
from sqlalchemy.ext.asyncio import async_sessionmaker

from app.core.config import settings
from app.modules.mfa import service
from app.modules.mfa.models import TelegramLoginRequest, TwoFactorLogin
from app.modules.mfa.service import TelegramAnswer
from app.modules.telegram import bot as telegram_bot
from app.modules.telegram import login_request
from app.modules.telegram import service as telegram_service
from tests.google_fake import KEY
from tests.telegram_fake import FakeTelegram, callback_update, feed
from tests.test_mfa import (
    API,
    NEW_PASSWORD,
    PASSWORD,
    WRONG,
    _confirm_address,
    _enable,
    _now_code,
    _pending,
    _verify,
)
from tests.test_telegram_login import BOT_TOKEN, _fresh, _link

TELEGRAM_ID = 777


@pytest.fixture
def sessions(db_engine):
    return async_sessionmaker(db_engine, expire_on_commit=False)


@pytest.fixture(autouse=True)
def configured(monkeypatch):
    """The key of the app's secrets, and a bot."""
    monkeypatch.setattr(settings, "CREDENTIALS_ENCRYPTION_KEY", KEY)
    monkeypatch.setattr(settings, "TELEGRAM_BOT_TOKEN", BOT_TOKEN)
    monkeypatch.setattr(settings, "TELEGRAM_BOT_USERNAME", "taskflow_test_bot")


@pytest.fixture
async def owner(client, user, db_engine):
    """A user with two-step login on and Telegram linked."""
    enabled = await _enable(client, user)
    await _link(db_engine, user["id"], TELEGRAM_ID)
    return {**user, **enabled}


async def _mini_app_login(client) -> str:
    r = await client.post(f"{API}/auth/telegram", json={"init_data": _fresh(TELEGRAM_ID)})
    assert r.status_code == 200, r.text
    return r.json()["mfa_token"]


# --- how the login began --------------------------------------------------------


async def test_a_password_login_is_marked_as_one(client, owner, sessions):
    await _pending(client)
    async with sessions() as s:
        assert (await s.scalars(select(TwoFactorLogin.by_password))).all() == [True]


async def test_a_mini_app_login_is_not(client, owner, sessions):
    await _mini_app_login(client)
    async with sessions() as s:
        assert (await s.scalars(select(TwoFactorLogin.by_password))).all() == [False]


# --- asking, answering, collecting: the service ------------------------------------


async def _ask(sessions, token: str) -> service.TelegramRequest:
    async with sessions() as s:
        request = await service.request_telegram(s, token)
        await s.commit()
        return request


async def _answer(sessions, request_id: int, number: int | None, telegram_id=TELEGRAM_ID):
    async with sessions() as s:
        answer = await service.answer_telegram(s, telegram_id, request_id, number)
        await s.commit()
        return answer


async def _collect(sessions, token: str):
    """What the page's question about the login gives: None, or the token."""
    async with sessions() as s:
        try:
            result = await service.finish_telegram_login(s, token)
        finally:
            await s.commit()
        return None if result is None else result[1]


async def _logins(sessions) -> int:
    async with sessions() as s:
        return await s.scalar(select(func.count()).select_from(TwoFactorLogin))


async def _expired(client, token: str, code: str) -> bool:
    r = await _verify(client, token, code)
    return r.status_code == 400 and r.json()["error"]["code"] == "mfa_login_expired"


async def test_the_right_number_finishes_exactly_this_login(client, owner, sessions):
    first, second = await _pending(client), await _pending(client)
    asked = await _ask(sessions, first)
    other = await _ask(sessions, second)
    assert asked.chat_id == TELEGRAM_ID
    assert 10 <= asked.number <= 99
    assert asked.number in asked.choices and len(set(asked.choices)) == 3
    assert all(10 <= n <= 99 for n in asked.choices)
    assert 0 < asked.expires_in <= 300
    assert await _collect(sessions, first) is None

    assert await _answer(sessions, asked.id, asked.number) is TelegramAnswer.APPROVED

    assert await _collect(sessions, second) is None
    token = await _collect(sessions, first)
    r = await client.get(f"{API}/users/me", headers={"Authorization": f"Bearer {token}"})
    assert r.json()["id"] == owner["id"]
    assert await _answer(sessions, other.id, other.number) is TelegramAnswer.APPROVED


async def test_an_approved_login_finishes_once(client, owner, sessions):
    token = await _pending(client)
    asked = await _ask(sessions, token)
    await _answer(sessions, asked.id, asked.number)
    assert await _collect(sessions, token)
    with pytest.raises(service.InvalidLogin):
        await _collect(sessions, token)
    assert await _expired(client, token, _now_code(owner["secret"], 1))


async def test_two_polls_at_once_give_one_token(client, owner, sessions):
    token = await _pending(client)
    asked = await _ask(sessions, token)
    await _answer(sessions, asked.id, asked.number)
    results = await asyncio.gather(
        *(_collect(sessions, token) for _ in range(4)), return_exceptions=True
    )
    assert len([r for r in results if isinstance(r, str)]) == 1, results
    assert len([r for r in results if isinstance(r, service.InvalidLogin)]) == 3, results


@pytest.mark.parametrize("press", ["no", "wrong number"])
async def test_no_or_a_wrong_number_cancels_the_login(client, owner, sessions, press):
    token = await _pending(client)
    asked = await _ask(sessions, token)
    wrong = next(n for n in asked.choices if n != asked.number)
    number, expected = (
        (None, TelegramAnswer.DENIED) if press == "no" else (wrong, TelegramAnswer.WRONG_NUMBER)
    )
    assert await _answer(sessions, asked.id, number) is expected
    assert await _logins(sessions) == 0
    for _ in range(2):  # a reload hears it too
        with pytest.raises(service.LoginDenied):
            await _collect(sessions, token)
    assert await _expired(client, token, _now_code(owner["secret"], 1))
    # The right number afterwards brings nothing back.
    assert await _answer(sessions, asked.id, asked.number) is TelegramAnswer.GONE


async def test_a_second_tap_changes_nothing(client, owner, sessions):
    token = await _pending(client)
    asked = await _ask(sessions, token)
    await _answer(sessions, asked.id, asked.number)
    assert await _answer(sessions, asked.id, None) is TelegramAnswer.GONE
    assert await _collect(sessions, token)


async def test_an_expired_request_is_gone(client, owner, sessions):
    token = await _pending(client)
    asked = await _ask(sessions, token)
    async with sessions() as s:
        await s.execute(update(TwoFactorLogin).values(expires_at=func.now()))
        await s.commit()
    assert await _answer(sessions, asked.id, asked.number) is TelegramAnswer.GONE
    with pytest.raises(service.InvalidLogin):
        await _collect(sessions, token)
    with pytest.raises(service.InvalidLogin):
        await _ask(sessions, token)


async def test_another_telegram_cannot_answer(client, owner, other_user, sessions, db_engine):
    await _link(db_engine, other_user["id"], 888)
    token = await _pending(client)
    asked = await _ask(sessions, token)
    for stranger in (888, 999):  # linked to someone else, linked to no one
        for number in (asked.number, None):
            answer = await _answer(sessions, asked.id, number, telegram_id=stranger)
            assert answer is TelegramAnswer.GONE
    assert await _collect(sessions, token) is None


async def _unlink(sessions, user_id: int) -> None:
    async with sessions() as s:
        await telegram_service.unlink(s, user_id)
        await s.commit()


async def test_an_unlinked_telegram_cannot_answer(client, owner, sessions):
    token = await _pending(client)
    asked = await _ask(sessions, token)
    await _unlink(sessions, owner["id"])
    assert await _answer(sessions, asked.id, asked.number) is TelegramAnswer.GONE


async def test_a_moved_telegram_cannot_answer(client, owner, other_user, sessions, db_engine):
    """The message went to this Telegram, which has another account since."""
    token = await _pending(client)
    asked = await _ask(sessions, token)
    await _unlink(sessions, owner["id"])
    await _link(db_engine, other_user["id"], TELEGRAM_ID)
    assert await _answer(sessions, asked.id, asked.number) is TelegramAnswer.GONE


async def test_unlinking_after_the_tap_gives_no_token(client, owner, sessions):
    token = await _pending(client)
    asked = await _ask(sessions, token)
    await _answer(sessions, asked.id, asked.number)
    await _unlink(sessions, owner["id"])
    with pytest.raises(service.InvalidLogin):
        await _collect(sessions, token)


async def test_a_password_change_after_the_tap_gives_no_token(client, owner, sessions):
    token = await _pending(client)
    asked = await _ask(sessions, token)
    await _answer(sessions, asked.id, asked.number)
    r = await client.post(
        f"{API}/auth/change-password",
        headers=owner["headers"],
        json={"current_password": PASSWORD, "new_password": NEW_PASSWORD},
    )
    assert r.status_code == 200, r.text
    with pytest.raises(service.InvalidLogin):
        await _collect(sessions, token)


async def test_turning_it_off_after_the_tap_gives_no_token(client, owner, sessions):
    token = await _pending(client)
    asked = await _ask(sessions, token)
    await _answer(sessions, asked.id, asked.number)
    r = await client.post(
        f"{API}/auth/mfa/disable", headers=owner["headers"], json={"password": PASSWORD}
    )
    assert r.status_code == 204, r.text
    with pytest.raises(service.InvalidLogin):
        await _collect(sessions, token)


async def test_a_code_typed_first_ends_the_request(client, owner, sessions):
    token = await _pending(client)
    asked = await _ask(sessions, token)
    assert (await _verify(client, token, owner["codes"][0])).status_code == 200
    assert await _answer(sessions, asked.id, asked.number) is TelegramAnswer.GONE
    with pytest.raises(service.InvalidLogin):
        await _collect(sessions, token)


async def test_a_mini_app_login_cannot_ask(client, owner, sessions):
    """Telegram began that login: confirming it there would be one factor
    used twice."""
    token = await _mini_app_login(client)
    with pytest.raises(service.NoTelegram):
        await _ask(sessions, token)


async def test_without_a_link_or_a_bot_there_is_nothing_to_ask(
    client, owner, sessions, monkeypatch
):
    token = await _pending(client)
    with monkeypatch.context() as m:
        m.setattr(settings, "TELEGRAM_BOT_TOKEN", None)
        with pytest.raises(service.NoTelegram):
            await _ask(sessions, token)
    await _unlink(sessions, owner["id"])
    with pytest.raises(service.NoTelegram):
        await _ask(sessions, token)


async def test_a_login_asks_once(client, owner, sessions):
    token = await _pending(client)
    await _ask(sessions, token)
    with pytest.raises(service.AlreadyAsked):
        await _ask(sessions, token)


async def test_a_made_up_login_cannot_ask_or_collect(client, owner, sessions):
    with pytest.raises(service.InvalidLogin):
        await _ask(sessions, "made-up")
    with pytest.raises(service.InvalidLogin):
        await _collect(sessions, "made-up")


async def _age_requests(sessions, by: timedelta) -> None:
    async with sessions() as s:
        await s.execute(
            update(TelegramLoginRequest).values(created_at=TelegramLoginRequest.created_at - by)
        )
        await s.commit()


async def test_three_requests_in_fifteen_minutes(client, owner, sessions):
    for _ in range(3):
        await _ask(sessions, await _pending(client))
    with pytest.raises(service.TooManyFailures) as e:
        await _ask(sessions, await _pending(client))
    assert 0 < e.value.retry_after <= 15 * 60
    await _age_requests(sessions, timedelta(minutes=15))
    await _ask(sessions, await _pending(client))


async def test_ten_requests_a_day(client, owner, sessions):
    for _ in range(10):
        await _ask(sessions, await _pending(client))
        await _age_requests(sessions, timedelta(minutes=16))
    with pytest.raises(service.TooManyFailures) as e:
        await _ask(sessions, await _pending(client))
    # The oldest is 160 minutes old: its day ends in 21 h 20 min.
    assert 21 * 3600 < e.value.retry_after <= 21 * 3600 + 20 * 60
    await _age_requests(sessions, timedelta(hours=24))
    await _ask(sessions, await _pending(client))
    async with sessions() as s:  # those of the day before are deleted
        assert await s.scalar(select(func.count()).select_from(TelegramLoginRequest)) == 1


async def test_requests_at_once_do_not_pass_the_limit(client, owner, sessions):
    tokens = [await _pending(client) for _ in range(5)]
    results = await asyncio.gather(*(_ask(sessions, t) for t in tokens), return_exceptions=True)
    assert len([r for r in results if isinstance(r, service.TelegramRequest)]) == 3, results
    assert len([r for r in results if isinstance(r, service.TooManyFailures)]) == 2, results


async def test_the_wrong_code_lock_does_not_stop_an_approval(client, owner, sessions):
    """Whoever knows the password can fill the count of wrong codes; the
    owner still gets in with Telegram."""
    for _ in range(2):
        stranger = await _pending(client)
        for _ in range(5):
            await _verify(client, stranger, WRONG)
    token = await _pending(client)
    assert (await _verify(client, token, _now_code(owner["secret"], 1))).status_code == 429
    asked = await _ask(sessions, token)
    assert await _answer(sessions, asked.id, asked.number) is TelegramAnswer.APPROVED
    assert await _collect(sessions, token)


@pytest.mark.parametrize(
    ("mail", "confirmed", "path"),
    [
        (True, True, "/forgot-password"),
        (True, False, "/settings"),  # no reset email goes to that address
        (False, True, "/settings"),
    ],
)
async def test_the_password_link(owner, sessions, monkeypatch, mail, confirmed, path):
    monkeypatch.setattr(settings, "SMTP_HOST", "smtp.example.com" if mail else None)
    monkeypatch.setattr(settings, "APP_URL", "https://taskflow.example.com")
    if confirmed:
        await _confirm_address(sessions, owner["id"])
    async with sessions() as s:
        link = await service.password_link(s, TELEGRAM_ID)
    assert link == f"https://taskflow.example.com{path}"


# --- the bot ------------------------------------------------------------------------


async def _tap(sessions, data: str, user_id: int = TELEGRAM_ID) -> FakeTelegram:
    return await feed(sessions, callback_update(data, user_id=user_id))


def _edited(telegram: FakeTelegram) -> list[EditMessageText]:
    return [c for c in telegram.calls if isinstance(c, EditMessageText)]


def test_the_message_offers_three_numbers_and_no():
    reply = telegram_bot.login_request_reply(7, (41, 12, 86))
    assert reply.markup is not None
    rows = [[(b.text, b.callback_data) for b in row] for row in reply.markup.inline_keyboard]
    assert rows == [
        [("41", "mfa:7:41"), ("12", "mfa:7:12"), ("86", "mfa:7:86")],
        [("No, it's not me", "mfa:7:x")],
    ]
    # Which of them is right only the login page shows.
    assert not any(n in reply.text for n in ("41", "12", "86"))


async def test_the_right_number_in_the_bot_lets_the_login_finish(client, owner, sessions):
    token = await _pending(client)
    asked = await _ask(sessions, token)
    telegram = await _tap(sessions, f"mfa:{asked.id}:{asked.number}")
    [edit] = _edited(telegram)
    assert edit.text == "✅ Login confirmed. Go back to the login page."
    assert edit.reply_markup is None
    assert len(telegram.answered()) == 1
    assert await _collect(sessions, token)


async def test_no_in_the_bot_cancels_and_offers_a_new_password(
    client, owner, sessions, monkeypatch
):
    monkeypatch.setattr(settings, "APP_URL", "https://taskflow.example.com")
    token = await _pending(client)
    asked = await _ask(sessions, token)
    [edit] = _edited(await _tap(sessions, f"mfa:{asked.id}:x"))
    assert edit.text == (
        "🚫 Login cancelled. Whoever tried it knows your password. "
        "Change it now: https://taskflow.example.com/settings"
    )
    assert edit.reply_markup is None
    with pytest.raises(service.LoginDenied):
        await _collect(sessions, token)


async def test_a_wrong_number_in_the_bot_says_so(client, owner, sessions, monkeypatch):
    monkeypatch.setattr(settings, "APP_URL", "https://taskflow.example.com")
    asked = await _ask(sessions, await _pending(client))
    wrong = next(n for n in asked.choices if n != asked.number)
    [edit] = _edited(await _tap(sessions, f"mfa:{asked.id}:{wrong}"))
    assert edit.text == (
        "🚫 That was not the number on the login page, so the login was cancelled. "
        "If you were not logging in, change your password: https://taskflow.example.com/settings"
    )


async def test_a_tap_that_is_too_late_leaves_the_text_without_buttons(client, owner, sessions):
    """A double tap must not write "no longer active" over "confirmed"."""
    token = await _pending(client)
    asked = await _ask(sessions, token)
    await _tap(sessions, f"mfa:{asked.id}:{asked.number}")
    telegram = await _tap(sessions, f"mfa:{asked.id}:{asked.number}")
    assert _edited(telegram) == []
    assert [a.text for a in telegram.answered()] == ["This login request is no longer active."]
    [buttons] = [c for c in telegram.calls if isinstance(c, EditMessageReplyMarkup)]
    assert buttons.reply_markup is None


async def test_a_strangers_tap_changes_nothing(client, owner, sessions):
    token = await _pending(client)
    asked = await _ask(sessions, token)
    telegram = await _tap(sessions, f"mfa:{asked.id}:{asked.number}", user_id=999)
    assert [a.text for a in telegram.answered()] == ["This login request is no longer active."]
    assert await _collect(sessions, token) is None


@pytest.mark.parametrize("data", ["mfa:9999999999:41", "mfa:123456:x"])
async def test_a_forged_request_is_gone(owner, sessions, data):
    telegram = await _tap(sessions, data)
    assert [a.text for a in telegram.answered()] == ["This login request is no longer active."]


class FailingTelegram(FakeTelegram):
    """Telegram that does not take the message."""

    def __init__(self, error) -> None:
        super().__init__()
        self.error = error
        self.closed = False

    async def make_request(self, bot, method, timeout=None):
        if self.error is None:
            await asyncio.sleep(60)
        raise self.error(method)

    async def close(self) -> None:
        self.closed = True


def _use(monkeypatch, telegram: FakeTelegram) -> FakeTelegram:
    monkeypatch.setattr(
        login_request, "make_bot", lambda: Bot(token="42:test-token", session=telegram)
    )
    return telegram


REQUEST = service.TelegramRequest(
    id=7, chat_id=TELEGRAM_ID, number=41, choices=(41, 12, 86), expires_in=300
)


async def test_the_message_goes_to_the_linked_chat(monkeypatch):
    telegram = _use(monkeypatch, FakeTelegram())
    await login_request.send_login_request(REQUEST)
    [message] = telegram.sent()
    assert message.chat_id == TELEGRAM_ID
    assert "Is this you logging in to TaskFlow?" in message.text


@pytest.mark.parametrize(
    "error",
    [
        lambda method: TelegramForbiddenError(method, "Forbidden: bot was blocked by the user"),
        lambda method: TelegramNetworkError(method, "https://x/bot42:test-token/sendMessage"),
        None,  # no answer at all
    ],
    ids=["blocked", "network", "silent"],
)
async def test_a_message_telegram_does_not_take(monkeypatch, caplog, error):
    monkeypatch.setattr(login_request, "SEND_TIMEOUT", 0.05)
    telegram = _use(monkeypatch, FailingTelegram(error))
    with pytest.raises(login_request.TelegramUnavailable) as e:
        await login_request.send_login_request(REQUEST)
    assert telegram.closed
    assert "Telegram did not take" in caplog.text
    for secret in ("test-token", "41"):
        assert secret not in caplog.text and secret not in str(e.value)
    assert e.value.__suppress_context__
