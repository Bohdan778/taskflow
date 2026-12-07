"""The Telegram bot's handlers (#30: /start <token>; the other commands come
with #31). Thin: the telegram service decides; the replies are here.

Only private chats: a link opened in a group would tie the group to nobody
in particular, so /start there is ignored and the token stays usable."""

from aiogram import Dispatcher, F, Router
from aiogram.enums import ChatType
from aiogram.filters import CommandObject, CommandStart
from aiogram.types import Message
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker

from app.modules.telegram import service
from app.modules.telegram.service import LinkResult

# The linked account is named (its email, masked): a link is a bearer token,
# and one someone else sent would otherwise move this Telegram to their
# account without a word.
LINKED = "Your Telegram is now connected to the TaskFlow account {account}."
MOVED = (
    "Your Telegram is now connected to the TaskFlow account {account}; "
    "it was disconnected from the account it had before."
)
INVALID = "This link has expired or was already used. Open Settings in TaskFlow and connect again."
NO_TOKEN = "To connect TaskFlow, open Settings in TaskFlow and press Connect Telegram."


def mask_email(email: str) -> str:
    """ann@example.com -> a***@example.com: enough to recognise one's own."""
    local, _, domain = email.partition("@")
    return f"{local[:1]}***@{domain}"


async def start_reply(
    session: AsyncSession,
    payload: str | None,
    *,
    telegram_user_id: int,
    chat_id: int,
    username: str | None,
) -> str:
    """The answer to /start <payload>, linking the account when the payload is
    a valid token. Commits."""
    if not payload:
        return NO_TOKEN
    outcome = await service.link_account(
        session, payload, telegram_user_id=telegram_user_id, chat_id=chat_id, username=username
    )
    await session.commit()
    if outcome.result is LinkResult.INVALID or outcome.email is None:
        return INVALID
    template = MOVED if outcome.result is LinkResult.MOVED else LINKED
    return template.format(account=mask_email(outcome.email))


def create_dispatcher(sessions: async_sessionmaker[AsyncSession]) -> Dispatcher:
    """A dispatcher with the bot's handlers; `sessions` opens a database
    session per update."""
    router = Router(name="telegram")

    @router.message(CommandStart(), F.chat.type == ChatType.PRIVATE)
    async def on_start(message: Message, command: CommandObject) -> None:
        user = message.from_user
        if user is None:  # a channel post; not in a private chat, but typed so
            return
        async with sessions() as session:
            reply = await start_reply(
                session,
                command.args.strip() if command.args else None,
                telegram_user_id=user.id,
                chat_id=message.chat.id,
                username=user.username,
            )
        await message.answer(reply)

    dispatcher = Dispatcher()
    dispatcher.include_router(router)
    return dispatcher
