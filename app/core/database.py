from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine
from sqlalchemy.orm import DeclarativeBase

from app.core.config import settings

# Postgres INTEGER is 32-bit: passing a larger value to a query makes asyncpg
# fail with a 500 instead of a 404/422.
INT_MAX = 2**31 - 1
# Primary keys are INTEGER, so larger ids can never exist.
ID_MAX = INT_MAX

engine = create_async_engine(settings.DATABASE_URL, echo=settings.ENV == "dev")

SessionLocal = async_sessionmaker(engine, expire_on_commit=False)


class Base(DeclarativeBase):
    pass


async def get_session():
    async with SessionLocal() as session:
        yield session
