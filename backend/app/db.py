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

# Sized for Supabase's Session pooler (port 5432), where every pooled connection
# holds a server connection and small projects allow only ~15-20 clients in total:
# keep workers x (POOL_SIZE + MAX_OVERFLOW) below the pooler's pool size.
POOL_SIZE = 3
MAX_OVERFLOW = 2
POOL_RECYCLE_SECONDS = 1800


def create_engine(settings: Settings) -> AsyncEngine:
    return create_async_engine(
        settings.database_url,
        pool_size=POOL_SIZE,
        max_overflow=MAX_OVERFLOW,
        pool_recycle=POOL_RECYCLE_SECONDS,
        pool_pre_ping=True,
    )


async def get_db(request: Request) -> AsyncIterator[AsyncSession]:
    maker: async_sessionmaker[AsyncSession] = request.app.state.sessionmaker
    async with maker() as session:
        yield session


DbSession = Annotated[AsyncSession, Depends(get_db)]
