"""The users' own keys for AI providers (#33, BYOK), and whose key answers a
user (#422, choose_model).

A key is checked with its provider before it is saved, so a typo shows in
Settings and not on the first chat (#36). It is stored encrypted with
CREDENTIALS_ENCRYPTION_KEY (app/core/encryption.py), which lives outside the
database: a copy of the database alone reveals no key. The encrypted text
also names the user and the provider, so a key copied into another row of
the database does not decrypt there.

The key never goes back out: the API shows its last KEY_HINT_LENGTH
characters, and nothing here logs it. get_api_key is for the server's own
calls to the provider (#36)."""

import logging
from dataclasses import dataclass, field

from sqlalchemy import delete, func, select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.core.encryption import DecryptionError, decrypt, encrypt
from app.modules.ai import cloudflare
from app.modules.ai.models import KEY_HINT_LENGTH, AIProviderConfig
from app.modules.ai.providers import AIProvider, AIProviderName, get_provider
from app.modules.users import service as user_service

logger = logging.getLogger(__name__)


class KeysUnavailable(Exception):
    """This server has no CREDENTIALS_ENCRYPTION_KEY to keep keys with."""


class MalformedKey(ValueError):
    """The text is not in the form of the provider's keys."""


class KeyUnreadable(Exception):
    """The saved key does not decrypt: CREDENTIALS_ENCRYPTION_KEY changed
    since it was saved, or the row was tampered with. The user saves it again."""


class NoModelAvailable(Exception):
    """Nobody can answer this user: they saved no key, and this server has no
    Cloudflare account (CLOUDFLARE_*)."""


@dataclass(frozen=True)
class ChosenModel:
    """Who answers a user, and the key to pass to provider.chat. own_key: the
    user pays for it; otherwise it is the server's, one limit for everyone."""

    provider: AIProvider
    api_key: str = field(repr=False)
    own_key: bool


def keys_available() -> bool:
    return settings.CREDENTIALS_ENCRYPTION_KEY is not None


def _bound(user_id: int, provider: AIProviderName, api_key: str) -> str:
    return f"{user_id}:{provider.value}:{api_key}"


async def list_configs(
    session: AsyncSession, user_id: int
) -> dict[AIProviderName, AIProviderConfig]:
    rows = await session.scalars(
        select(AIProviderConfig).where(AIProviderConfig.user_id == user_id)
    )
    known = {p.value for p in AIProviderName}
    return {AIProviderName(row.provider): row for row in rows if row.provider in known}


async def get_config(
    session: AsyncSession, user_id: int, provider: AIProviderName
) -> AIProviderConfig | None:
    return await session.scalar(
        select(AIProviderConfig).where(
            AIProviderConfig.user_id == user_id, AIProviderConfig.provider == provider.value
        )
    )


async def save_key(
    session: AsyncSession,
    user_id: int,
    provider: AIProviderName,
    api_key: str,
    *,
    token_version: int,
) -> AIProviderConfig:
    """Check the key with the provider, then save it in place of the one
    saved before, if any. Raises KeysUnavailable, MalformedKey,
    providers.KeyRejected, providers.ProviderUnavailable, or
    users.service.SessionEnded if every session of the user ended since the
    request's token was checked (#313). Commits before asking the provider,
    so that no transaction (and its connection) waits for it."""
    if not keys_available():
        raise KeysUnavailable
    api_key = api_key.strip()
    implementation = get_provider(provider)
    if not implementation.looks_like_key(api_key):
        raise MalformedKey
    await session.commit()
    try:
        await implementation.verify_key(api_key)
    except Exception as exc:
        # The class only: an exception's text is the provider's.
        logger.info(
            "AI key of user %s for %s not saved: %s", user_id, provider.value, type(exc).__name__
        )
        raise
    await user_service.hold_session(session, user_id, token_version)
    values = {
        "encrypted_api_key": encrypt(_bound(user_id, provider, api_key)),
        "key_hint": api_key[-KEY_HINT_LENGTH:],
        "updated_at": func.now(),
    }
    config = await session.scalar(
        insert(AIProviderConfig)
        .values(user_id=user_id, provider=provider.value, **values)
        .on_conflict_do_update(constraint="uq_ai_provider_configs_user_id_provider", set_=values)
        .returning(AIProviderConfig),
        execution_options={"populate_existing": True},
    )
    assert config is not None
    await session.commit()
    logger.info("AI key of user %s for %s saved", user_id, provider.value)
    return config


async def delete_key(session: AsyncSession, user_id: int, provider: AIProviderName) -> None:
    """Forget the user's key for the provider, if there is one."""
    await session.execute(
        delete(AIProviderConfig).where(
            AIProviderConfig.user_id == user_id, AIProviderConfig.provider == provider.value
        )
    )
    await session.commit()


async def forget_after_sessions_end(session: AsyncSession, user_id: int) -> None:
    """When every session of the user ends (log out everywhere, a password
    change or reset; #313): forget their AI keys, as Telegram and Google go
    too. A stolen token could have put the thief's own key in place, which
    would send the owner's data to the provider under the thief's account.
    In the caller's transaction, which holds the user's row; no commit."""
    await session.execute(delete(AIProviderConfig).where(AIProviderConfig.user_id == user_id))


async def get_api_key(session: AsyncSession, user_id: int, provider: AIProviderName) -> str | None:
    """The user's key for the provider, for the server's own calls to it;
    None if there is none. Raises KeyUnreadable. Never send it to a client
    or put it in a log."""
    config = await get_config(session, user_id, provider)
    if config is None:
        return None
    prefix = _bound(user_id, provider, "")
    try:
        text = decrypt(config.encrypted_api_key)
    except DecryptionError as exc:
        raise KeyUnreadable from exc
    if not text.startswith(prefix):
        raise KeyUnreadable
    return text[len(prefix) :]


async def choose_model(session: AsyncSession, user_id: int) -> ChosenModel:
    """The user's own key if they saved one, else the server's Cloudflare
    account. Raises NoModelAvailable, or KeyUnreadable for a saved key that
    does not decrypt: by saving it the user chose who gets their data, so the
    server's account does not step in without a word. For the same reason a
    caller must not turn to it when the user's own key is refused."""
    for name in AIProviderName:
        api_key = await get_api_key(session, user_id, name)
        if api_key is not None:
            return ChosenModel(get_provider(name), api_key, own_key=True)
    token = settings.CLOUDFLARE_AI_TOKEN
    if token is None or not cloudflare.configured():
        raise NoModelAvailable
    return ChosenModel(cloudflare.CloudflareProvider(), token, own_key=False)
