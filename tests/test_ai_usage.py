"""The AI usage log and limits (#37): what a question costs, who may ask, and
how much the server's free Cloudflare account answers in a day."""

import pytest
from sqlalchemy import delete, func, select
from sqlalchemy.ext.asyncio import async_sessionmaker

from app.modules.ai.models import AIUsage
from app.modules.users.models import User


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
