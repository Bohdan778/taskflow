from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine
from sqlalchemy.orm import DeclarativeBase

from app.core.config import settings

# Primary keys are Postgres INTEGER (32-bit): larger ids can never exist, and
# passing one to a query makes asyncpg fail with a 500 instead of a 404/422.
ID_MAX = 2**31 - 1

engine = create_async_engine(settings.DATABASE_URL, echo=settings.ENV == "dev")

SessionLocal = async_sessionmaker(engine, expire_on_commit=False)


class Base(DeclarativeBase):
    pass


async def get_session():
    async with SessionLocal() as session:
        yield session
