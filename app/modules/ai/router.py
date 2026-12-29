from typing import Any

from fastapi import APIRouter, Depends
from sqlalchemy.ext.asyncio import AsyncSession

from app.core import rate_limit
from app.core.database import get_session
from app.core.dependencies import get_current_user
from app.core.errors import ApiError
from app.modules.ai import service
from app.modules.ai.models import AIProviderConfig
from app.modules.ai.providers import (
    PROVIDERS,
    AIProviderName,
    KeyRejected,
    ProviderUnavailable,
)
from app.modules.ai.schemas import AIKeyIn, AIProviderStatus, AIUsageToday
from app.modules.users.models import User
from app.modules.users.service import SessionEnded

router = APIRouter(prefix="/ai/providers", tags=["ai"])
usage_router = APIRouter(prefix="/ai", tags=["ai"])

_SAVE_ERRORS: dict[int | str, dict[str, Any]] = {
    400: {
        "description": "Not a key of this provider (invalid_key_format), or the provider "
        "does not accept it (key_rejected)"
    },
    502: {"description": "The provider did not answer whether the key works"},
    503: {"description": "This server cannot keep keys (no CREDENTIALS_ENCRYPTION_KEY)"},
    **rate_limit.TOO_MANY_REQUESTS,
}


def _status(provider: AIProviderName, config: AIProviderConfig | None) -> AIProviderStatus:
    return AIProviderStatus(
        provider=provider,
        name=PROVIDERS[provider].display_name,
        available=service.keys_available(),
        connected=config is not None,
        key_hint=config.key_hint if config else None,
        updated_at=config.updated_at if config else None,
    )


@router.get("", response_model=list[AIProviderStatus])
async def list_ai_providers(
    session: AsyncSession = Depends(get_session),
    current_user: User = Depends(get_current_user),
):
    """Every provider the assistant can use, and whether the user saved a
    key for it. Never the key itself: only its last characters."""
    configs = await service.list_configs(session, current_user.id)
    return [_status(provider, configs.get(provider)) for provider in PROVIDERS]


@router.put("/{provider}", response_model=AIProviderStatus, responses=_SAVE_ERRORS)
async def save_ai_key(
    provider: AIProviderName,
    payload: AIKeyIn,
    session: AsyncSession = Depends(get_session),
    current_user: User = Depends(get_current_user),
):
    """Save the user's own key for the provider (BYOK), in place of the one
    saved before. The provider is asked first whether the key works, which
    costs the user nothing; a key it refuses is not saved. Counts against
    the user's limit for saving keys."""
    if not service.keys_available():
        raise ApiError(503, "This server cannot keep API keys", code="ai_keys_unavailable")
    await rate_limit.hit((rate_limit.ai_key_per_user(), str(current_user.id)))
    try:
        config = await service.save_key(
            session,
            current_user.id,
            provider,
            payload.api_key.get_secret_value(),
            token_version=current_user.token_version,
        )
    except service.MalformedKey as exc:
        raise ApiError(
            400,
            f"This is not a {PROVIDERS[provider].display_name} API key",
            code="invalid_key_format",
        ) from exc
    except KeyRejected as exc:
        raise ApiError(
            400,
            f"{PROVIDERS[provider].display_name} did not accept this key. "
            "Check that it is active and copied in full.",
            code="key_rejected",
        ) from exc
    except ProviderUnavailable as exc:
        raise ApiError(
            502,
            f"{PROVIDERS[provider].display_name} did not answer. Try again in a minute.",
            code="provider_unavailable",
        ) from exc
    except SessionEnded as exc:
        # The same 401 as a token get_current_user turns away (#313).
        raise ApiError(401, "Invalid or expired token") from exc
    return _status(provider, config)


@router.delete("/{provider}", status_code=204)
async def delete_ai_key(
    provider: AIProviderName,
    session: AsyncSession = Depends(get_session),
    current_user: User = Depends(get_current_user),
):
    """Forget the user's key for the provider. Nothing to forget is fine."""
    await service.delete_key(session, current_user.id, provider)


@usage_router.get("/usage", response_model=AIUsageToday)
async def get_ai_usage(
    session: AsyncSession = Depends(get_session),
    current_user: User = Depends(get_current_user),
):
    """The user's questions to the assistant today, and how many the server's
    free key still answers (#37). Never the questions themselves."""
    return await service.usage_today(session, current_user)
