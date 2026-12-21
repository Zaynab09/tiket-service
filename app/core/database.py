import os
from collections.abc import AsyncIterator

from dotenv import load_dotenv
from sqlalchemy.engine import URL, make_url
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine
from sqlalchemy.orm import DeclarativeBase

load_dotenv()


def database_url() -> URL:
    value = make_url(os.environ["DATABASE_URL"])
    if value.get_backend_name() != "postgresql":
        raise ValueError("DATABASE_URL must point to PostgreSQL")
    return value.set(drivername="postgresql+asyncpg")


class Base(DeclarativeBase):
    pass


engine = create_async_engine(database_url(), pool_size=12, max_overflow=4, pool_pre_ping=True)
sessions = async_sessionmaker(engine, expire_on_commit=False)


async def session_dependency() -> AsyncIterator[AsyncSession]:
    async with sessions() as session:
        yield session
