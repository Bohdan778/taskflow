"""Users and their settings. Nothing here commits: the caller commits."""

from datetime import UTC, date, datetime, time
from zoneinfo import ZoneInfo

from sqlalchemy import ColumnElement, func, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import UNIQUE_VIOLATION, violates
from app.modules.users.models import EMAIL_UNIQUE, User, UserSettings


class SessionEnded(ValueError):
    """Every session of the user was ended after this request's token was
    checked: the token no longer authenticates, so nothing is changed."""


async def hold_session(session: AsyncSession, user_id: int, token_version: int) -> None:
    """In the caller's transaction, before it writes something that outlives
    the request (a Telegram link token, a Google connection; #313): hold the
    user's row as long as it still has this token version. Ending every
    session updates that row, so it waits until this transaction is over and
    then removes what it wrote; if it went first, this raises SessionEnded.

    FOR SHARE, not FOR KEY SHARE: the token-version UPDATE takes FOR NO KEY
    UPDATE, which only FOR SHARE and stronger hold off."""
    held = await session.scalar(
        select(User.id)
        .where(User.id == user_id, User.token_version == token_version)
        .with_for_update(read=True)
    )
    if held is None:
        raise SessionEnded


class EmailTaken(ValueError):
    """A user with this email already exists."""


async def register_user(session: AsyncSession, email: str, password_hash: str | None) -> User:
    """Add a user together with its default settings row; without a
    password_hash for one who signs up with Google (#209).

    Raises EmailTaken if the email is already registered, in any case."""
    existing = await session.scalar(select(User.id).where(_same_email(email)))
    if existing is not None:
        raise EmailTaken(email)
    user = User(email=email, password_hash=password_hash)
    # The check above cannot see a registration of the same email that is
    # not committed yet: the INSERT then waits for it and, once it commits,
    # breaks the unique index (#302). The savepoint keeps that failure from
    # aborting the transaction, and it is reported like the check's.
    try:
        async with session.begin_nested():
            session.add(user)
            await session.flush()
    except IntegrityError as e:
        if not violates(e, UNIQUE_VIOLATION, EMAIL_UNIQUE):
            raise
        raise EmailTaken(email) from e
    session.add(UserSettings(user_id=user.id))
    await session.flush()
    return user


async def get_by_email(session: AsyncSession, email: str) -> User | None:
    """The user with this email, in any case."""
    return await session.scalar(select(User).where(_same_email(email)))


def _same_email(email: str) -> ColumnElement[bool]:
    """Bob@ and bob@ are one mailbox (#251). lower(email), not email: an
    address stored before #251 may keep upper-case letters, and the unique
    index EMAIL_UNIQUE serves this condition."""
    return func.lower(User.email) == email.lower()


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


def midnight(day: date, zone: ZoneInfo) -> datetime:
    """The start of the local day as a UTC instant: built from the local date,
    since a day with a change to or from summer time is not 24 hours long."""
    return datetime.combine(day, time(0), tzinfo=zone).astimezone(UTC)


class InvalidWorkHours(ValueError):
    """The working day would not end after it starts."""


# An end of the working day at 00:00 is the midnight that closes the day
# (24:00), so 16:00-00:00 is possible (#89). The same rule is the CHECK
# ck_user_settings_work_day_order.
MIDNIGHT = time(0)


def ends_after_start(start: time, end: time) -> bool:
    """Whether working hours start..end are a working day: the end is later
    than the start or is 00:00, the end of the day. Hours that run over
    midnight (22:00-06:00) are not."""
    return end == MIDNIGHT or end > start


async def update_settings(session: AsyncSession, user_id: int, fields: dict) -> UserSettings:
    """Apply already validated fields to the user's settings. Raises
    InvalidWorkHours if, with the stored value standing in for a field not
    sent, the working day would not end after it starts (00:00 as the end is
    the end of the day)."""
    settings = await get_settings(session, user_id)
    start = fields.get("work_day_start", settings.work_day_start)
    end = fields.get("work_day_end", settings.work_day_end)
    if not ends_after_start(start, end):
        raise InvalidWorkHours(
            "work_day_end must be after work_day_start, or 00:00 for the end of the day"
        )
    for name, value in fields.items():
        setattr(settings, name, value)
    return settings
