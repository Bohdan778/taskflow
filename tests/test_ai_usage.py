"""The AI usage log and limits (#37): what a question costs, who may ask, and
how much the server's free Cloudflare account answers in a day."""

import asyncio
import logging
from datetime import UTC, datetime, timedelta
from decimal import Decimal

import pytest
from sqlalchemy import delete, func, select
from sqlalchemy.ext.asyncio import async_sessionmaker

from app import worker
from app.core import rate_limit
from app.core.config import settings
from app.modules.ai import cloudflare, service
from app.modules.ai.chat import Usage
from app.modules.ai.cloudflare import CloudflareProvider
from app.modules.ai.models import AIUsage
from app.modules.ai.providers import AnthropicProvider
from app.modules.ai.service import ChosenModel
from app.modules.users.models import User
from tests.anthropic_fake import GOOD_KEY
from tests.locks import run_after_commit_of


@pytest.fixture
async def db_session(db_engine):
    async with async_sessionmaker(db_engine, expire_on_commit=False)() as session:
        yield session


async def _rows(session, user_id: int | None = None) -> list[AIUsage]:
    query = select(AIUsage).order_by(AIUsage.id)
    if user_id is not None:
        query = query.where(AIUsage.user_id == user_id)
    return list(await session.scalars(query.execution_options(populate_existing=True)))


# --- the table ----------------------------------------------------------------


def test_the_table_keeps_no_text_of_questions_or_answers():
    # Counts, names and amounts only: what was asked and answered stays out.
    assert set(AIUsage.__table__.columns.keys()) == {
        "id",
        "user_id",
        "created_at",
        "finished_at",
        "own_key",
        "provider",
        "model",
        "input_tokens",
        "output_tokens",
        "estimated_cost",
        "cost_unit",
        "outcome",
    }


async def test_rows_go_with_the_account(user, db_session):
    db_session.add(
        AIUsage(
            user_id=user["id"],
            own_key=False,
            provider="cloudflare",
            model="m",
            estimated_cost=1,
            cost_unit="neurons",
        )
    )
    await db_session.commit()

    await db_session.execute(delete(User).where(User.id == user["id"]))
    await db_session.commit()

    assert await db_session.scalar(select(func.count()).select_from(AIUsage)) == 0


# --- start and finish a question --------------------------------------------

NOON = datetime(2026, 12, 29, 12, 0, tzinfo=UTC)


def _server() -> ChosenModel:
    return ChosenModel(CloudflareProvider(), "server-token", own_key=False)


def _own() -> ChosenModel:
    return ChosenModel(AnthropicProvider(), "sk-ant-own", own_key=True)


async def _user(session, user_id: int) -> User:
    found = await session.get(User, user_id, populate_existing=True)
    assert found is not None
    return found


async def _ask(session, user_id: int, chosen=None, now=NOON) -> int:
    return await service.start_question(
        session, await _user(session, user_id), chosen or _server(), now=now
    )


async def _spent(session, user_id: int, neurons: float, now=NOON, commit=True) -> None:
    """A finished question of the server's key that cost this much."""
    session.add(
        AIUsage(
            user_id=user_id,
            created_at=now,
            finished_at=now,
            own_key=False,
            provider="cloudflare",
            model="m",
            estimated_cost=Decimal(str(neurons)),
            cost_unit="neurons",
            outcome="ok",
        )
    )
    if commit:
        await session.commit()
    else:
        await session.flush()


async def test_a_question_is_recorded_before_the_model_answers(user, db_session):
    question = await _ask(db_session, user["id"])

    [row] = await _rows(db_session)
    assert row.id == question
    assert (row.own_key, row.provider, row.model) == (
        False,
        "cloudflare",
        settings.CLOUDFLARE_AI_MODEL,
    )
    assert row.created_at == NOON
    # Running, and holding its reservation against the site's budget.
    assert row.finished_at is None and row.outcome is None
    assert row.estimated_cost == settings.AI_NEURONS_PER_QUESTION
    assert row.cost_unit == "neurons"


async def test_finishing_writes_the_tokens_and_their_cost(user, db_session):
    question = await _ask(db_session, user["id"])
    await service.finish_question(
        db_session, question, _server(), Usage(1_000_000, 100_000), service.UsageOutcome.OK
    )

    [row] = await _rows(db_session)
    assert (row.input_tokens, row.output_tokens) == (1_000_000, 100_000)
    # 9,091 Neurons a million in, 27,273 a million out.
    assert row.estimated_cost == Decimal("11818.3")
    assert row.outcome == "ok" and row.finished_at is not None


async def test_own_key_costs_dollars(user, db_session):
    question = await _ask(db_session, user["id"], _own())
    await service.finish_question(
        db_session, question, _own(), Usage(1_000_000, 1_000_000), service.UsageOutcome.OK
    )

    [row] = await _rows(db_session)
    assert (row.own_key, row.provider, row.model) == (True, "anthropic", "claude-haiku-5-5")
    # claude-haiku-5-5: $0.10 a million in, $0.50 a million out.
    assert (row.estimated_cost, row.cost_unit) == (Decimal("0.6"), "usd")


async def test_a_failure_that_spent_tokens_is_counted(user, db_session):
    question = await _ask(db_session, user["id"])
    await service.finish_question(
        db_session, question, _server(), Usage(500, 20), service.UsageOutcome.UNAVAILABLE
    )

    [row] = await _rows(db_session)
    assert (row.input_tokens, row.output_tokens, row.outcome) == (500, 20, "unavailable")


@pytest.mark.parametrize(
    "outcome", [service.UsageOutcome.KEY_REJECTED, service.UsageOutcome.LIMIT_REACHED]
)
async def test_a_question_the_model_never_saw_does_not_count(user, db_session, outcome):
    question = await _ask(db_session, user["id"])
    await service.finish_question(db_session, question, _server(), Usage(0, 0), outcome)

    assert await _rows(db_session) == []


@pytest.mark.parametrize("outcome", [service.UsageOutcome.UNAVAILABLE, service.UsageOutcome.ERROR])
async def test_a_question_that_timed_out_keeps_its_reservation(user, db_session, outcome):
    # The provider may have answered and billed it: the budget stays safe.
    question = await _ask(db_session, user["id"])
    await service.finish_question(db_session, question, _server(), Usage(0, 0), outcome)

    [row] = await _rows(db_session)
    assert row.estimated_cost == settings.AI_NEURONS_PER_QUESTION
    assert row.outcome == outcome.value and row.finished_at is not None


async def test_five_free_questions_a_day(user, db_session):
    for _ in range(settings.AI_FREE_QUESTIONS_PER_DAY):
        await _ask(db_session, user["id"])

    with pytest.raises(service.DailyLimitReached) as caught:
        await _ask(db_session, user["id"])
    assert caught.value.resets_at == datetime(2026, 12, 30, tzinfo=UTC)
    assert len(await _rows(db_session)) == settings.AI_FREE_QUESTIONS_PER_DAY


async def test_the_day_starts_at_midnight_utc(user, db_session):
    for _ in range(settings.AI_FREE_QUESTIONS_PER_DAY):
        await _ask(db_session, user["id"], now=datetime(2026, 12, 28, 23, 59, tzinfo=UTC))

    await _ask(db_session, user["id"], now=datetime(2026, 12, 29, 0, 0, tzinfo=UTC))


async def test_others_questions_are_not_yours(user, other_user, db_session):
    for _ in range(settings.AI_FREE_QUESTIONS_PER_DAY):
        await _ask(db_session, other_user["id"])

    await _ask(db_session, user["id"])


async def test_the_site_budget_stops_everyone(user, other_user, db_session):
    reserve = settings.AI_NEURONS_PER_QUESTION
    await _spent(db_session, other_user["id"], settings.AI_FREE_NEURONS_PER_DAY - reserve)
    await _ask(db_session, user["id"])  # exactly at the budget

    with pytest.raises(service.SiteLimitReached) as caught:
        await _ask(db_session, user["id"])
    assert caught.value.resets_at == datetime(2026, 12, 30, tzinfo=UTC)


async def test_yesterdays_spending_is_not_todays(user, other_user, db_session):
    await _spent(
        db_session,
        other_user["id"],
        settings.AI_FREE_NEURONS_PER_DAY,
        now=datetime(2026, 12, 28, 18, 0, tzinfo=UTC),
    )
    await _ask(db_session, user["id"])


async def test_own_key_is_not_held_by_the_free_limits(user, other_user, db_session):
    await _spent(db_session, other_user["id"], settings.AI_FREE_NEURONS_PER_DAY)
    for _ in range(settings.AI_FREE_QUESTIONS_PER_DAY + 1):
        await _ask(db_session, user["id"], _own())

    rows = await _rows(db_session, user["id"])
    assert len(rows) == settings.AI_FREE_QUESTIONS_PER_DAY + 1
    assert all(row.own_key and row.cost_unit == "usd" for row in rows)


async def test_own_key_questions_leave_the_free_ones(user, db_session):
    for _ in range(settings.AI_FREE_QUESTIONS_PER_DAY):
        await _ask(db_session, user["id"], _own())

    await _ask(db_session, user["id"])


async def test_unconfirmed_email_waits_when_the_server_sends_mail(user, db_session, monkeypatch):
    monkeypatch.setattr(settings, "SMTP_HOST", "smtp.example.com")
    with pytest.raises(service.EmailNotConfirmed):
        await _ask(db_session, user["id"])

    # Their own key: they pay, nothing to protect.
    await _ask(db_session, user["id"], _own())

    found = await _user(db_session, user["id"])
    found.email_verified_at = NOON
    await db_session.commit()
    await _ask(db_session, user["id"])


async def test_a_refusal_leaves_the_callers_objects_usable(user, db_session, monkeypatch):
    # The chat's route still reads current_user after a refusal, to answer it.
    found = await _user(db_session, user["id"])
    monkeypatch.setattr(settings, "AI_FREE_QUESTIONS_PER_DAY", 0)
    with pytest.raises(service.DailyLimitReached):
        await service.start_question(db_session, found, _server(), now=NOON)
    assert found.email == user["email"]

    monkeypatch.setattr(settings, "AI_FREE_NEURONS_PER_DAY", 0)
    monkeypatch.setattr(settings, "AI_FREE_QUESTIONS_PER_DAY", 5)
    with pytest.raises(service.SiteLimitReached):
        await service.start_question(db_session, found, _server(), now=NOON)
    assert found.email == user["email"]

    monkeypatch.setattr(settings, "SMTP_HOST", "smtp.example.com")
    with pytest.raises(service.EmailNotConfirmed):
        await service.start_question(db_session, found, _server(), now=NOON)
    assert not db_session.in_transaction()


async def test_without_mail_nobody_could_confirm(user, db_session):
    assert settings.SMTP_HOST is None
    await _ask(db_session, user["id"])


async def test_two_questions_at_once_do_not_pass_the_limit(user, db_engine, monkeypatch):
    monkeypatch.setattr(settings, "AI_FREE_QUESTIONS_PER_DAY", 1)
    sessions = async_sessionmaker(db_engine, expire_on_commit=False)

    async def ask() -> bool:
        async with sessions() as session:
            try:
                await _ask(session, user["id"])
            except service.DailyLimitReached:
                return False
            return True

    results = await asyncio.gather(*(ask() for _ in range(4)))
    assert sorted(results) == [False, False, False, True]


async def test_a_question_waits_for_one_that_takes_the_last_of_the_budget(
    user, other_user, db_engine, monkeypatch
):
    # Room for one reservation in the whole site. Another user's question is
    # taking it right now, in a transaction not yet committed: this one must
    # wait for it, then see the budget spent.
    monkeypatch.setattr(settings, "AI_FREE_NEURONS_PER_DAY", settings.AI_NEURONS_PER_QUESTION)
    sessions = async_sessionmaker(db_engine, expire_on_commit=False)

    async def ask() -> str:
        async with sessions() as session:
            try:
                await _ask(session, user["id"])
            except service.SiteLimitReached:
                return "refused"
            return "answered"

    async with sessions() as other:
        await other.execute(select(func.pg_advisory_xact_lock(service.FREE_LIMITS_LOCK, 0)))
        await _spent(other, other_user["id"], settings.AI_NEURONS_PER_QUESTION, commit=False)
        assert await run_after_commit_of(other, ask()) == "refused"


async def test_no_text_in_the_logs(user, db_session, caplog, monkeypatch):
    caplog.set_level(logging.DEBUG, logger="app.modules.ai")
    question = await _ask(db_session, user["id"])
    await service.finish_question(
        db_session, question, _server(), Usage(10, 5), service.UsageOutcome.OK
    )
    monkeypatch.setattr(settings, "AI_FREE_QUESTIONS_PER_DAY", 1)
    with pytest.raises(service.DailyLimitReached):
        await _ask(db_session, user["id"])

    # The service is never given a question's text, and what it logs could
    # carry none: ids, counts and outcomes only.
    records = [r for r in caplog.records if r.name.startswith("app.modules.ai")]
    assert len(records) >= 2
    for record in records:
        assert all(isinstance(arg, int | service.UsageOutcome) for arg in record.args or ())


# --- the rate limit of questions, both keys ---------------------------------


async def test_questions_have_a_rate_limit_per_user(monkeypatch):
    monkeypatch.setattr(settings, "RATE_LIMIT_ENABLED", True)
    monkeypatch.setattr(settings, "RATE_LIMIT_AI_CHAT_PER_USER", 2)
    monkeypatch.setattr(settings, "RATE_LIMIT_AI_CHAT_WINDOW_MINUTES", 10)
    rule = rate_limit.ai_chat_per_user()
    assert rule.window_seconds == 600

    await rate_limit.hit((rule, "1"))
    await rate_limit.hit((rule, "1"))
    await rate_limit.hit((rule, "2"))  # another user's count
    with pytest.raises(rate_limit.RateLimited):
        await rate_limit.hit((rule, "1"))


# --- how long the record is kept --------------------------------------------


async def test_old_questions_are_deleted(user, db_session):
    days = settings.AI_USAGE_RETENTION_DAYS
    await _spent(db_session, user["id"], 1, now=NOON - timedelta(days=days, seconds=1))
    await _spent(db_session, user["id"], 2, now=NOON - timedelta(days=days - 1))

    assert await service.purge_old_usage(db_session, now=NOON) == 1
    [kept] = await _rows(db_session)
    assert kept.estimated_cost == 2


def test_beat_deletes_old_questions():
    entry = worker.celery_app.conf.beat_schedule["purge-ai-usage"]
    assert entry["task"] == "ai.purge_usage"
    assert entry["schedule"] == worker.AI_USAGE_PURGE_INTERVAL.total_seconds()
    assert "ai.purge_usage" in worker.celery_app.tasks


async def test_the_purge_task_commits(user, db_engine):
    sessions = async_sessionmaker(db_engine, expire_on_commit=False)
    async with sessions() as session:
        await _spent(session, user["id"], 1, now=datetime(2000, 1, 1, tzinfo=UTC))

    # A task starts its own event loop: run it in a thread.
    assert await asyncio.to_thread(worker.purge_ai_usage) == 1
    async with sessions() as session:
        assert await _rows(session) == []


# --- GET /api/v1/ai/usage (shown by #423) -------------------------------------


async def test_usage_with_the_server_key(client, user, other_user, cloudflare_fake, db_session):
    now = datetime.now(UTC)
    await _ask(db_session, user["id"], now=now)
    await _ask(db_session, user["id"], now=now)
    await _ask(db_session, other_user["id"], now=now)
    await _ask(db_session, user["id"], now=now - timedelta(days=1))

    r = await client.get("/api/v1/ai/usage", headers=user["headers"])

    assert r.status_code == 200, r.text
    body = r.json()
    _, tomorrow = service.day_bounds(now)
    assert datetime.fromisoformat(body.pop("resets_at")) == tomorrow
    assert body == {
        "source": "server",
        "asked_today": 2,
        "free_questions_per_day": settings.AI_FREE_QUESTIONS_PER_DAY,
        "free_questions_left": settings.AI_FREE_QUESTIONS_PER_DAY - 2,
        "site_limit_reached": False,
        "email_confirmation_required": False,
    }


async def test_usage_when_the_site_spent_its_budget(
    client, user, other_user, cloudflare_fake, db_session
):
    await _spent(
        db_session, other_user["id"], settings.AI_FREE_NEURONS_PER_DAY, now=datetime.now(UTC)
    )

    body = (await client.get("/api/v1/ai/usage", headers=user["headers"])).json()

    assert body["site_limit_reached"] is True
    assert body["free_questions_left"] == settings.AI_FREE_QUESTIONS_PER_DAY


async def test_usage_left_never_goes_below_zero(
    client, user, cloudflare_fake, db_session, monkeypatch
):
    for _ in range(3):
        await _ask(db_session, user["id"], now=datetime.now(UTC))
    monkeypatch.setattr(settings, "AI_FREE_QUESTIONS_PER_DAY", 2)

    body = (await client.get("/api/v1/ai/usage", headers=user["headers"])).json()

    assert (body["asked_today"], body["free_questions_left"]) == (3, 0)


async def test_usage_with_an_own_key(client, user, anthropic_fake, cloudflare_fake, db_session):
    r = await client.put(
        "/api/v1/ai/providers/anthropic", headers=user["headers"], json={"api_key": GOOD_KEY}
    )
    assert r.status_code == 200, r.text
    await _ask(db_session, user["id"], _own(), now=datetime.now(UTC))

    body = (await client.get("/api/v1/ai/usage", headers=user["headers"])).json()

    assert body["source"] == "own_key"
    assert body["asked_today"] == 1
    # Their own key has no daily limit of the server.
    assert body["free_questions_per_day"] is None and body["free_questions_left"] is None
    assert body["email_confirmation_required"] is False


async def test_usage_with_no_model(client, user):
    body = (await client.get("/api/v1/ai/usage", headers=user["headers"])).json()

    assert body["source"] == "none"
    assert body["free_questions_left"] is None


async def test_usage_says_the_email_needs_confirming(client, user, cloudflare_fake, monkeypatch):
    monkeypatch.setattr(settings, "SMTP_HOST", "smtp.example.com")

    body = (await client.get("/api/v1/ai/usage", headers=user["headers"])).json()

    assert body["email_confirmation_required"] is True


async def test_usage_needs_a_login(client):
    assert (await client.get("/api/v1/ai/usage")).status_code == 401


# --- the price of another Cloudflare model ----------------------------------


def test_another_cloudflare_model_is_priced_as_the_default(caplog, monkeypatch):
    monkeypatch.setattr(settings, "CLOUDFLARE_AI_MODEL", "@cf/some/other-model")
    with caplog.at_level(logging.WARNING, logger="app.modules.ai.cloudflare"):
        cloudflare.warn_if_priced_as_default()
    assert "@cf/some/other-model" in caplog.text
    assert "AI_FREE_NEURONS_PER_DAY" in caplog.text


def test_the_default_model_needs_no_warning(caplog):
    with caplog.at_level(logging.WARNING, logger="app.modules.ai.cloudflare"):
        cloudflare.warn_if_priced_as_default()
    assert caplog.text == ""


async def test_the_api_warns_at_start(monkeypatch):
    from app import main

    called = []
    monkeypatch.setattr(main.cloudflare, "warn_if_priced_as_default", lambda: called.append(1))
    async with main.lifespan(main.app):
        pass
    assert called == [1]
