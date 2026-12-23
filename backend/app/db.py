"""Database engine and per-request sessions (Supabase Postgres via asyncpg).

The backend connects with a privileged role that bypasses row-level security,
so every query that touches user data must filter by the authenticated user.
"""

from collections.abc import AsyncIterator
from typing import Annotated

from fastapi import Depends, Request
from sqlalchemy.ext.asyncio import (
    AsyncEngine,
    AsyncSession,
    async_sessionmaker,
    create_async_engine,
)

from app.config import Settings

# Per copy of the backend. Supabase's Transaction pooler (port 6543) takes 200 clients
# or more. Its Session pooler (port 5432) takes only ~15-20 on small projects: there,
# keep copies x (POOL_SIZE + MAX_OVERFLOW) below its pool size.
POOL_SIZE = 3
MAX_OVERFLOW = 2
# Short, because a serverless host pauses idle copies, and their connections can die.
POOL_RECYCLE_SECONDS = 300
# The Transaction pooler can give each transaction another server connection, where a
# statement prepared earlier doesn't exist. asyncpg's cache and SQLAlchemy's are both off.
NO_PREPARED_STATEMENTS = {"statement_cache_size": 0, "prepared_statement_cache_size": 0}


def create_engine(settings: Settings) -> AsyncEngine:
    return create_async_engine(
        settings.database_url,
        pool_size=POOL_SIZE,
        max_overflow=MAX_OVERFLOW,
        pool_recycle=POOL_RECYCLE_SECONDS,
        pool_pre_ping=True,
        connect_args=NO_PREPARED_STATEMENTS,
    )


async def get_db(request: Request) -> AsyncIterator[AsyncSession]:
    maker: async_sessionmaker[AsyncSession] = request.app.state.sessionmaker
    async with maker() as session:
        yield session


DbSession = Annotated[AsyncSession, Depends(get_db)]
