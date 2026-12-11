"""Integration tests run against a real Postgres with the Supabase migrations applied.

Locally: `supabase db start` from the repo root, then `uv run pytest -m integration`.
They are skipped when TEST_DATABASE_URL is not set.
"""

import os
import uuid
from collections.abc import AsyncIterator

import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncConnection, AsyncSession, create_async_engine

DATABASE_URL = os.environ.get("TEST_DATABASE_URL")


def pytest_collection_modifyitems(items: list[pytest.Item]) -> None:
    for item in items:
        if "integration" in str(item.path):
            item.add_marker(pytest.mark.integration)
            if not DATABASE_URL:
                item.add_marker(pytest.mark.skip(reason="TEST_DATABASE_URL not set"))


@pytest.fixture
async def connection() -> AsyncIterator[AsyncConnection]:
    assert DATABASE_URL
    engine = create_async_engine(DATABASE_URL)
    async with engine.connect() as conn:
        transaction = await conn.begin()
        try:
            yield conn
        finally:
            await transaction.rollback()
    await engine.dispose()


@pytest.fixture
async def db(connection: AsyncConnection) -> AsyncIterator[AsyncSession]:
    # Every test runs inside one outer transaction that is rolled back.
    session = AsyncSession(bind=connection, join_transaction_mode="create_savepoint")
    try:
        yield session
    finally:
        await session.close()


async def make_user(db: AsyncSession, email: str) -> uuid.UUID:
    user_id = uuid.uuid4()
    await db.execute(
        text("insert into auth.users (id, email) values (:id, :email)"),
        {"id": user_id, "email": email},
    )
    return user_id
