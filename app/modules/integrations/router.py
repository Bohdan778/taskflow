from typing import Any

from fastapi import APIRouter, Depends, HTTPException
from sqlalchemy.ext.asyncio import AsyncSession

from app.core import rate_limit
from app.core.config import settings
from app.core.database import get_session
from app.core.dependencies import get_current_user
from app.modules.integrations import google, service
from app.modules.integrations.models import Integration
from app.modules.integrations.schemas import (
    GoogleAuthorization,
    GoogleCalendarStatus,
    GoogleCallback,
)
from app.modules.users.models import User
from app.modules.users.service import SessionEnded

router = APIRouter(prefix="/integrations/google-calendar", tags=["integrations"])

_NOT_CONFIGURED: dict[int | str, dict[str, Any]] = {
    503: {"description": "This server has no Google client configured"}
}


def _require_google() -> None:
    if not settings.google_enabled:
        raise HTTPException(status_code=503, detail="Google Calendar is not configured")


def _status(integration: Integration | None) -> GoogleCalendarStatus:
    return GoogleCalendarStatus(
        available=settings.google_enabled,
        status=integration.status if integration else None,
        email=integration.account_email if integration else None,
        connected_at=integration.connected_at if integration else None,
        last_synced_at=integration.last_synced_at if integration else None,
        last_error=integration.last_error if integration else None,
    )


@router.get("", response_model=GoogleCalendarStatus)
async def read_google_calendar(
    session: AsyncSession = Depends(get_session),
    current_user: User = Depends(get_current_user),
):
    """Whether the user's Google account is connected, whether this server
    can connect one (available), and how copying the events to it goes."""
    return _status(await service.get_google(session, current_user.id))


@router.post(
    "/authorize",
    response_model=GoogleAuthorization,
    responses={**_NOT_CONFIGURED, **rate_limit.TOO_MANY_REQUESTS},
)
async def authorize_google_calendar(current_user: User = Depends(get_current_user)):
    """The address of Google's consent page. From there Google sends the
    browser to the frontend's callback page, within 10 minutes. Counts
    against the user's limit for connecting (#236)."""
    _require_google()
    await rate_limit.hit((rate_limit.google_per_user(), str(current_user.id)))
    return GoogleAuthorization(url=service.start_google(current_user.id))


@router.post(
    "/callback",
    response_model=GoogleCalendarStatus,
    responses={
        400: {"description": "Expired, started by another user, or no calendar permission"},
        502: {"description": "Google did not answer as expected"},
        **_NOT_CONFIGURED,
    },
)
async def finish_google_calendar(
    payload: GoogleCallback,
    session: AsyncSession = Depends(get_session),
    current_user: User = Depends(get_current_user),
):
    """Finish connecting with the code and the state Google sent the browser
    back with. Only the user who started can, and once. Not rate limited:
    a 429 here would waste the consent just given, and the state it needs
    comes only from authorize, which is (#236)."""
    _require_google()
    try:
        integration = await service.connect_google(
            session,
            current_user.id,
            code=payload.code,
            state=payload.state,
            token_version=current_user.token_version,
        )
    except SessionEnded as exc:
        # The same 401 as a token get_current_user turns away (#313).
        raise HTTPException(status_code=401, detail="Invalid or expired token") from exc
    except (service.InvalidState, google.CodeRefused) as exc:
        raise HTTPException(
            status_code=400,
            detail="This Google sign-in has expired or was already used. Connect again.",
        ) from exc
    except service.CalendarAccessNotGranted as exc:
        raise HTTPException(
            status_code=400,
            detail="TaskFlow needs the permission for your calendar's events. "
            "Connect again and keep its box ticked.",
        ) from exc
    except google.GoogleError as exc:
        raise HTTPException(
            status_code=502, detail="Google did not answer as expected. Connect again."
        ) from exc
    return _status(integration)


@router.delete("", status_code=204)
async def disconnect_google_calendar(
    session: AsyncSession = Depends(get_session),
    current_user: User = Depends(get_current_user),
):
    """Forget the user's Google account and take TaskFlow's access to it
    back; nothing to do when none is connected."""
    await service.disconnect_google(session, current_user.id)
