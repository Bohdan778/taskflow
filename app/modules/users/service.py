"""Users and their settings. Nothing here commits: the caller commits."""

from datetime import date, datetime
from zoneinfo import ZoneInfo

from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.modules.users.models import User, UserSettings


class EmailTaken(ValueError):
    """A user with this email already exists."""


async def register_user(session: AsyncSession, email: str, password_hash: str) -> User:
    """Add a user together with its default settings row.

    Raises EmailTaken if the email is already registered."""
    existing = await session.scalar(select(User.id).where(User.email == email))
    if existing is not None:
        raise EmailTaken(email)
    user = User(email=email, password_hash=password_hash)
    session.add(user)
    await session.flush()
    session.add(UserSettings(user_id=user.id))
    await session.flush()
    return user


async def get_by_email(session: AsyncSession, email: str) -> User | None:
    return await session.scalar(select(User).where(User.email == email))


async def get_settings(session: AsyncSession, user_id: int) -> UserSettings:
    """The user's settings. A missing row (e.g. a user inserted outside the
    API) is created with the defaults instead of failing."""
    settings = await session.get(UserSettings, user_id)
    if settings is not None:
        return settings
    # ON CONFLICT: two concurrent first reads must not fail on the primary key.
    await session.execute(insert(UserSettings).values(user_id=user_id).on_conflict_do_nothing())
    settings = await session.get(UserSettings, user_id)
    assert settings is not None  # just inserted, or by the concurrent request
    return settings


async def today(session: AsyncSession, user_id: int) -> date:
    """The current date where the user is, in the timezone from their
    settings, not the server's: a habit marked at 00:30 in Kyiv counts for
    that day even while it is still yesterday in UTC."""
    settings = await get_settings(session, user_id)
    return datetime.now(ZoneInfo(settings.timezone)).date()


class InvalidWorkHours(ValueError):
    """The working day would not end after it starts."""


async def update_settings(session: AsyncSession, user_id: int, fields: dict) -> UserSettings:
    """Apply already validated fields to the user's settings. Raises
    InvalidWorkHours if, with the stored value standing in for a field not
    sent, the working day would not end after it starts."""
    settings = await get_settings(session, user_id)
    start = fields.get("work_day_start", settings.work_day_start)
    end = fields.get("work_day_end", settings.work_day_end)
    if end <= start:
        raise InvalidWorkHours("work_day_end must be after work_day_start")
    for name, value in fields.items():
        setattr(settings, name, value)
    return settings
