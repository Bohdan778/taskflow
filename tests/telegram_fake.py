"""A local stand-in for the Telegram Bot API and builders of incoming updates,
for driving the bot's dispatcher in tests."""

from datetime import UTC, datetime

from aiogram import Bot
from aiogram.client.session.base import BaseSession
from aiogram.exceptions import TelegramBadRequest
from aiogram.methods import (
    AnswerCallbackQuery,
    EditMessageReplyMarkup,
    GetMe,
    SendMessage,
    SetChatMenuButton,
    SetMessageReaction,
    SetMyCommands,
    SetMyDescription,
    SetMyShortDescription,
    TelegramMethod,
)
from aiogram.types import CallbackQuery, Chat, InlineKeyboardMarkup, MessageOriginHiddenUser, Update
from aiogram.types import Message as TgMessage
from aiogram.types import User as TgUser
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.modules.telegram import bot

BOT_USER = TgUser(id=42, is_bot=True, first_name="TaskFlow", username="taskflow_test_bot")
GROUP_CHAT_ID = -100123


class FakeTelegram(BaseSession):
    """Answers the bot's Telegram API calls locally and records them."""

    def __init__(self, *, fail_reactions: bool = False) -> None:
        super().__init__()
        self.calls: list[TelegramMethod] = []
        self.fail_reactions = fail_reactions

    async def make_request(self, bot, method, timeout=None):  # type: ignore[no-untyped-def]
        self.calls.append(method)
        if isinstance(method, GetMe):
            return BOT_USER
        if isinstance(method, SetMessageReaction):
            if self.fail_reactions:
                raise TelegramBadRequest(method, "Bad Request: message to react not found")
            return True
        if isinstance(
            method,
            AnswerCallbackQuery
            | EditMessageReplyMarkup
            | SetChatMenuButton
            | SetMyCommands
            | SetMyDescription
            | SetMyShortDescription,
        ):
            return True
        return TgMessage(
            message_id=2,
            date=datetime.now(UTC),
            chat=Chat(id=method.chat_id, type="private"),
            text=method.text,
        )

    async def stream_content(self, *args, **kwargs):  # type: ignore[no-untyped-def]
        raise NotImplementedError
        yield b""

    async def close(self) -> None:
        pass

    def sent(self) -> list[SendMessage]:
        return [c for c in self.calls if isinstance(c, SendMessage)]

    def answered(self) -> list[AnswerCallbackQuery]:
        return [c for c in self.calls if isinstance(c, AnswerCallbackQuery)]


def _chat(telegram_user_id: int, chat_type: str) -> Chat:
    chat_id = telegram_user_id if chat_type == "private" else GROUP_CHAT_ID
    return Chat(id=chat_id, type=chat_type)


def _sender(telegram_user_id: int) -> TgUser:
    return TgUser(id=telegram_user_id, is_bot=False, first_name="Some", username="someone")


def message_update(
    text: str | None,
    *,
    user_id: int = 777,
    chat_type: str = "private",
    forwarded: bool = False,
    caption: str | None = None,
    media_group_id: str | None = None,
) -> Update:
    """A text message from the Telegram user `user_id`; in a private chat its
    chat id is the user id, as in Telegram. `forwarded` makes it forwarded
    from someone; `caption` with text None is a photo's caption."""
    return Update(
        update_id=1,
        message=TgMessage(
            message_id=1,
            date=datetime.now(UTC),
            chat=_chat(user_id, chat_type),
            from_user=_sender(user_id),
            text=text,
            caption=caption,
            media_group_id=media_group_id,
            forward_origin=(
                MessageOriginHiddenUser(date=datetime.now(UTC), sender_user_name="Ann")
                if forwarded
                else None
            ),
        ),
    )


def callback_update(
    data: str,
    *,
    user_id: int = 777,
    chat_type: str = "private",
    markup: InlineKeyboardMarkup | None = None,
) -> Update:
    """A press of an inline button with callback data `data` under a bot
    message, which has the buttons `markup`."""
    return Update(
        update_id=1,
        callback_query=CallbackQuery(
            id="cb-1",
            from_user=_sender(user_id),
            chat_instance="ci-1",
            data=data,
            message=TgMessage(
                message_id=5,
                date=datetime.now(UTC),
                chat=_chat(user_id, chat_type),
                from_user=BOT_USER,
                text="a list",
                reply_markup=markup,
            ),
        ),
    )


async def feed(
    sessions: async_sessionmaker[AsyncSession],
    update: Update,
    telegram: FakeTelegram | None = None,
) -> FakeTelegram:
    """Run one update through the bot's dispatcher; the calls it made to Telegram."""
    telegram = telegram or FakeTelegram()
    tg_bot = Bot(token="42:test-token", session=telegram)
    await bot.create_dispatcher(sessions).feed_update(tg_bot, update)
    return telegram
