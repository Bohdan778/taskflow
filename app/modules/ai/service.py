"""The users' own keys for AI providers (#33, BYOK), whose key answers a
user (#422, choose_model), and the record and limits of questions (#37,
start_question and finish_question).

A key is checked with its provider before it is saved, so a typo shows in
Settings and not on the first chat (#36). It is stored encrypted with
CREDENTIALS_ENCRYPTION_KEY (app/core/encryption.py), which lives outside the
database: a copy of the database alone reveals no key. The encrypted text
also names the user and the provider, so a key copied into another row of
the database does not decrypt there.

The key never goes back out: the API shows its last KEY_HINT_LENGTH
characters, and nothing here logs it. get_api_key is for the server's own
calls to the provider (#36)."""

import enum
import logging
from dataclasses import dataclass, field
from datetime import UTC, datetime, time, timedelta
from typing import Literal

from sqlalchemy import delete, func, select, text
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.core.config import settings
from app.core.encryption import DecryptionError, decrypt, encrypt
from app.modules.ai import cloudflare
from app.modules.ai.chat import Cost, Usage
from app.modules.ai.models import KEY_HINT_LENGTH, AIProviderConfig, AIUsage
from app.modules.ai.providers import AIProvider, AIProviderName, get_provider
from app.modules.users import service as user_service
from app.modules.users.models import User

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


# --- the record and limits of questions (#37) --------------------------------
#
# The chat (#36) asks start_question before the model and finish_question
# after it, whatever the outcome. A question is one call of the chat with all
# its rounds of tools; its tokens add up in one row of ai_usage_log, which
# holds no text of the question or the answer.
#
# The server's free key has two limits a UTC day, counted in the database
# and not in Redis (app/core/rate_limit.py skips its limits when Redis is
# down, which here would let the whole budget through): questions per user,
# and Neurons for the whole site. A running question holds
# AI_NEURONS_PER_QUESTION of the budget until it ends. The check and the new
# row are made under one advisory lock and committed together, so questions
# asked at once are counted one after another.

# pg_advisory_xact_lock key of the free limits: one budget, one lock.
_FREE_LIMITS_LOCK = 0x41_49_37_00  # "AI", #37


class UsageOutcome(enum.StrEnum):
    """How a question ended, as finish_question records it."""

    OK = "ok"  # the model answered
    LENGTH = "length"  # cut at the limit of tokens
    REFUSED = "refused"
    KEY_REJECTED = "key_rejected"
    LIMIT_REACHED = "limit_reached"  # the provider's limit or balance
    UNAVAILABLE = "unavailable"
    ERROR = "error"  # anything else


# Outcomes where the model did not take the question at all.
_MODEL_NEVER_ASKED = {UsageOutcome.KEY_REJECTED, UsageOutcome.LIMIT_REACHED}
# Outcomes where nobody knows what the provider spent.
_SPENT_UNKNOWN = {UsageOutcome.UNAVAILABLE, UsageOutcome.ERROR}


class QuestionRefused(Exception):
    """The server's free key does not answer this question."""


class EmailNotConfirmed(QuestionRefused):
    """The server sends mail (SMTP_HOST) and the user has not confirmed their
    address: new accounts must not be a way round the daily limit."""


class DailyLimitReached(QuestionRefused):
    """The user asked AI_FREE_QUESTIONS_PER_DAY questions today."""

    def __init__(self, resets_at: datetime) -> None:
        super().__init__()
        self.resets_at = resets_at


class SiteLimitReached(QuestionRefused):
    """The site spent its AI_FREE_NEURONS_PER_DAY today."""

    def __init__(self, resets_at: datetime) -> None:
        super().__init__()
        self.resets_at = resets_at


def day_bounds(now: datetime) -> tuple[datetime, datetime]:
    """The UTC day of now: its start, and the start of the next one."""
    start = datetime.combine(now.astimezone(UTC).date(), time(), tzinfo=UTC)
    return start, start + timedelta(days=1)


def _now(now: datetime | None) -> datetime:
    return now if now is not None else datetime.now(UTC)


async def free_questions_today(session: AsyncSession, user_id: int, since: datetime) -> int:
    """Questions the user asked the server's key since the start of the day."""
    count = await session.scalar(
        select(func.count())
        .select_from(AIUsage)
        .where(AIUsage.user_id == user_id, AIUsage.created_at >= since, AIUsage.own_key.is_(False))
    )
    return count or 0


async def free_neurons_today(session: AsyncSession, since: datetime) -> float:
    """Neurons the site spent or holds since the start of the day."""
    spent = await session.scalar(
        select(func.coalesce(func.sum(AIUsage.estimated_cost), 0)).where(
            AIUsage.created_at >= since, AIUsage.own_key.is_(False)
        )
    )
    return float(spent or 0)


def needs_confirmed_email(user: User) -> bool:
    return settings.SMTP_HOST is not None and user.email_verified_at is None


async def start_question(
    session: AsyncSession, user: User, chosen: ChosenModel, *, now: datetime | None = None
) -> int:
    """Record a question before its model is asked; returns the row's id for
    finish_question. For the server's key, first check its limits: raises
    EmailNotConfirmed, DailyLimitReached or SiteLimitReached, and records
    nothing then. Commits either way, so that no transaction waits for the
    model, and a refusal leaves the caller's objects (current_user) as they
    were: a rollback would expire them."""
    now = _now(now)
    user_id = user.id
    cost = chosen.provider.cost(Usage(0, 0))
    if not chosen.own_key:
        if needs_confirmed_email(user):
            await session.commit()
            raise EmailNotConfirmed
        await session.execute(
            text("SELECT pg_advisory_xact_lock(:key)"), {"key": _FREE_LIMITS_LOCK}
        )
        start, resets_at = day_bounds(now)
        if (
            await free_questions_today(session, user_id, start)
            >= settings.AI_FREE_QUESTIONS_PER_DAY
        ):
            await session.commit()  # nothing written; the lock goes
            logger.info("AI question of user %s refused: daily limit", user_id)
            raise DailyLimitReached(resets_at)
        reserve = settings.AI_NEURONS_PER_QUESTION
        if await free_neurons_today(session, start) + reserve > settings.AI_FREE_NEURONS_PER_DAY:
            await session.commit()
            logger.warning("AI question of user %s refused: the site's budget is spent", user_id)
            raise SiteLimitReached(resets_at)
        cost = Cost(cost.amount + reserve, cost.unit)
    row = AIUsage(
        user_id=user_id,
        created_at=now,
        own_key=chosen.own_key,
        provider=chosen.provider.name,
        model=chosen.provider.model,
        estimated_cost=cost.amount,
        cost_unit=cost.unit,
    )
    session.add(row)
    await session.commit()
    return row.id


async def finish_question(
    session: AsyncSession,
    question_id: int,
    chosen: ChosenModel,
    usage: Usage,
    outcome: UsageOutcome,
) -> None:
    """Record how the question ended: the tokens of all its rounds and what
    they cost, in place of the reservation. A question the model never saw
    (the key refused, the provider's limit reached) and no token spent is not
    counted: its row goes. One that failed otherwise with no tokens known
    (a timeout, an error) keeps its reservation: the provider may have
    answered and billed it all the same. Commits."""
    no_tokens = usage.input_tokens == 0 and usage.output_tokens == 0
    row = await session.get(AIUsage, question_id)
    if row is not None and no_tokens and outcome in _MODEL_NEVER_ASKED:
        await session.delete(row)
    elif row is not None:
        if not (no_tokens and outcome in _SPENT_UNKNOWN):
            cost = chosen.provider.cost(usage)
            row.estimated_cost = cost.amount
            row.cost_unit = cost.unit
        row.input_tokens = usage.input_tokens
        row.output_tokens = usage.output_tokens
        row.outcome = outcome.value
        row.finished_at = func.now()
    await session.commit()
    logger.info(
        "AI question %s ended: %s, %s tokens in, %s out",
        question_id,
        outcome.value,
        usage.input_tokens,
        usage.output_tokens,
    )


async def purge_old_usage(session: AsyncSession, *, now: datetime | None = None) -> int:
    """Delete the questions older than AI_USAGE_RETENTION_DAYS; returns how
    many. Commits."""
    before = _now(now) - timedelta(days=settings.AI_USAGE_RETENTION_DAYS)
    result = await session.execute(delete(AIUsage).where(AIUsage.created_at < before))
    await session.commit()
    deleted: int = result.rowcount  # type: ignore[attr-defined]
    if deleted:
        logger.info(
            "AI usage: %s questions older than %s days deleted",
            deleted,
            settings.AI_USAGE_RETENTION_DAYS,
        )
    return deleted


ModelSource = Literal["own_key", "server", "none"]


@dataclass(frozen=True)
class UsageToday:
    """What the assistant's page shows (#423) of the user's questions today.
    The free_* fields are None unless the server's key answers the user."""

    source: ModelSource
    asked_today: int
    free_questions_per_day: int | None
    free_questions_left: int | None
    site_limit_reached: bool
    email_confirmation_required: bool
    resets_at: datetime


async def usage_today(
    session: AsyncSession, user: User, *, now: datetime | None = None
) -> UsageToday:
    """The user's questions of the UTC day, and what they may still ask. Whose
    key answers is told as choose_model decides it, without decrypting a key."""
    start, resets_at = day_bounds(_now(now))
    if await list_configs(session, user.id):
        source: ModelSource = "own_key"
    elif settings.CLOUDFLARE_AI_TOKEN is not None and cloudflare.configured():
        source = "server"
    else:
        source = "none"
    asked = await session.scalar(
        select(func.count())
        .select_from(AIUsage)
        .where(AIUsage.user_id == user.id, AIUsage.created_at >= start)
    )
    per_day = left = None
    site_reached = False
    if source == "server":
        per_day = settings.AI_FREE_QUESTIONS_PER_DAY
        left = max(0, per_day - await free_questions_today(session, user.id, start))
        spent = await free_neurons_today(session, start)
        site_reached = spent + settings.AI_NEURONS_PER_QUESTION > settings.AI_FREE_NEURONS_PER_DAY
    return UsageToday(
        source=source,
        asked_today=asked or 0,
        free_questions_per_day=per_day,
        free_questions_left=left,
        site_limit_reached=site_reached,
        email_confirmation_required=source == "server" and needs_confirmed_email(user),
        resets_at=resets_at,
    )
