"""Registration, login, password changes and logging out everywhere.
Nothing here commits: the caller commits.

EmailTaken is the users module's exception, re-exported so that the auth
router depends on this service only."""

from sqlalchemy import update
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.security import (
    create_access_token,
    hash_password,
    verify_password,
    verify_password_of_nobody,
)
from app.modules.users import service as user_service
from app.modules.users.models import User

EmailTaken = user_service.EmailTaken


class InvalidCredentials(ValueError):
    """No user with this email, or a wrong password (deliberately the same)."""


class WrongPassword(ValueError):
    """The current password given for a change is not the user's."""


async def register(session: AsyncSession, email: str, password: str) -> User:
    """Add a user with a hashed password and default settings.
    Raises EmailTaken."""
    return await user_service.register_user(session, email, await hash_password(password))


async def login(session: AsyncSession, email: str, password: str) -> str:
    """An access token for the user. Raises InvalidCredentials."""
    user = await user_service.get_by_email(session, email)
    if user is None:
        # As long as a wrong password takes, so the time does not tell (#254).
        await verify_password_of_nobody(password)
        raise InvalidCredentials
    if not await verify_password(user.password_hash, password):
        raise InvalidCredentials
    return create_access_token(user.id, user.token_version)


async def change_password(session: AsyncSession, user: User, current: str, new: str) -> str:
    """Set a new password and end every session of the user (#237): their
    tokens stop working, on this device too. Returns a token for this device
    to go on with. Raises WrongPassword."""
    if not await verify_password(user.password_hash, current):
        raise WrongPassword
    return create_access_token(
        user.id, await _new_token_version(session, user, password_hash=await hash_password(new))
    )


async def logout_everywhere(session: AsyncSession, user: User) -> None:
    """End every session of the user, this one too (#237)."""
    await _new_token_version(session, user)


async def _new_token_version(session: AsyncSession, user: User, **changes: str) -> int:
    """Raise the user's token version, so every token made before no longer
    authenticates, together with `changes` to the user's row. Counted by the
    database, not from the version read earlier: of two requests at once
    neither undoes the other's raise."""
    version = await session.scalar(
        update(User)
        .where(User.id == user.id)
        .values(token_version=User.token_version + 1, **changes)
        .returning(User.token_version)
        # The user object is the one get_current_user loaded: keep it current.
        .execution_options(synchronize_session="fetch")
    )
    assert version is not None  # the user authenticated in this request
    return version
