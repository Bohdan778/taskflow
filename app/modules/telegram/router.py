from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.ext.asyncio import AsyncSession

from app.core import rate_limit
from app.core.config import settings
from app.core.database import get_session
from app.core.dependencies import get_current_user
from app.core.errors import ApiError
from app.modules.telegram import service
from app.modules.telegram.schemas import TelegramLink, TelegramLinkRequest, TelegramStatus
from app.modules.users.models import User
from app.modules.users.service import SessionEnded

router = APIRouter(prefix="/telegram", tags=["telegram"])


@router.get("", response_model=TelegramStatus)
async def read_telegram_status(
    session: AsyncSession = Depends(get_session),
    current_user: User = Depends(get_current_user),
):
    """Whether the user's Telegram is linked, and whether this server has a
    bot to link it to (available)."""
    account = await service.get_account(session, current_user.id)
    return TelegramStatus(
        available=settings.telegram_enabled,
        linked=account is not None,
        username=account.username if account else None,
        linked_at=account.linked_at if account else None,
    )


@router.post(
    "/link-token",
    response_model=TelegramLink,
    status_code=201,
    responses={
        400: {"description": "The password is wrong (code wrong_password)"},
        409: {
            "description": (
                "The user signs in with Google only: set a password first (code no_password)"
            )
        },
        503: {"description": "This server has no Telegram bot configured"},
        **rate_limit.TOO_MANY_REQUESTS,
    },
)
async def create_telegram_link(
    data: TelegramLinkRequest,
    session: AsyncSession = Depends(get_session),
    current_user: User = Depends(get_current_user),
):
    """A one-time link that opens the bot in Telegram and links the account
    there (its /start). It works once, until expires_at (10 minutes by
    default), and asking for a new one makes the earlier one stop working.
    The linked Telegram signs in without the password, so making the link
    takes it (#401); a wrong one counts as a guess at it, as a password
    change does (#236)."""
    if not settings.telegram_enabled:
        raise HTTPException(status_code=503, detail="Telegram bot is not configured")
    limit = (rate_limit.password_change_per_user(), str(current_user.id))
    await rate_limit.hit(limit)
    try:
        token, expires_at = await service.start_link(session, current_user, data.password)
    except service.NoPassword as e:
        raise ApiError(409, "Set a password first", code="no_password") from e
    except service.WrongPassword as e:
        raise ApiError(400, "The password is incorrect", code="wrong_password") from e
    except SessionEnded as e:
        # The same 401 as a token get_current_user turns away (#313).
        raise HTTPException(status_code=401, detail="Invalid or expired token") from e
    await session.commit()
    await rate_limit.clear(limit)
    return TelegramLink(
        url=f"https://t.me/{settings.TELEGRAM_BOT_USERNAME}?start={token}",
        expires_at=expires_at,
        expires_in=int(service.link_lifetime().total_seconds()),
    )


@router.delete("", status_code=204)
async def unlink_telegram(
    session: AsyncSession = Depends(get_session),
    current_user: User = Depends(get_current_user),
):
    """Unlink the user's Telegram account; nothing to do when none is linked."""
    await service.unlink(session, current_user.id)
    await session.commit()
