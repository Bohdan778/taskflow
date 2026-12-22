"""FastAPI dependencies shared by every router.

get_current_user is the one place in core that knows modules: the user model
and the tokens logged out on their device. Every module needs the
authenticated user, so it lives here (as the spec places dependencies in
core) rather than in each module."""

from dataclasses import dataclass

from fastapi import Depends, HTTPException
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from sqlalchemy import exists, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.database import get_session
from app.core.request_context import user_id_var
from app.core.security import TokenClaims, decode_access_token
from app.modules.auth.models import RevokedToken
from app.modules.users.models import User

bearer_scheme = HTTPBearer()


@dataclass(frozen=True)
class CurrentSession:
    """The authenticated user and the claims of the token they came with."""

    user: User
    claims: TokenClaims


async def get_current_session(
    credentials: HTTPAuthorizationCredentials = Depends(bearer_scheme),
    session: AsyncSession = Depends(get_session),
) -> CurrentSession:
    claims = decode_access_token(credentials.credentials)
    if claims is None:
        raise HTTPException(status_code=401, detail="Invalid or expired token")
    user = await session.get(User, claims.user_id)
    if user is None:
        raise HTTPException(status_code=401, detail="User not found")
    # A token made before the password changed or the user logged out
    # everywhere (#237), or one logged out on its device (#328).
    if user.token_version != claims.version or await session.scalar(
        select(exists().where(RevokedToken.jti == claims.jti))
    ):
        raise HTTPException(status_code=401, detail="Invalid or expired token")
    user_id_var.set(user.id)  # on the request's log lines (#230)
    return CurrentSession(user, claims)


async def get_current_user(current: CurrentSession = Depends(get_current_session)) -> User:
    return current.user
