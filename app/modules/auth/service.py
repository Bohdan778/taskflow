"""Registration and login. Nothing here commits: the caller commits.

EmailTaken is the users module's exception, re-exported so that the auth
router depends on this service only."""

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
    return create_access_token(user.id)
