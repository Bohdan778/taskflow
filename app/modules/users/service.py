"""Users and their settings. Nothing here commits: the caller commits."""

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


async def update_settings(session: AsyncSession, user_id: int, fields: dict) -> UserSettings:
    """Apply already validated fields to the user's settings."""
    settings = await get_settings(session, user_id)
    for name, value in fields.items():
        setattr(settings, name, value)
    return settings
