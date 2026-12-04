from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine
from sqlalchemy.orm import DeclarativeBase

from app.core.config import settings

# Postgres INTEGER is 32-bit. Cap with INT_MAX every client value that goes
# into a query as an integer (column values such as minutes, offsets):
# a larger one makes asyncpg fail with a 500 instead of a 422.
INT_MAX = 2**31 - 1
# Primary keys are INTEGER, so larger ids can never exist: cap ids with ID_MAX.
ID_MAX = INT_MAX

engine = create_async_engine(settings.DATABASE_URL, echo=settings.ENV == "dev")

SessionLocal = async_sessionmaker(engine, expire_on_commit=False)


class Base(DeclarativeBase):
    pass


async def get_session():
    async with SessionLocal() as session:
        yield session
