"""The engine the app uses, against a real Postgres."""

from sqlalchemy import text

from app.config import Settings
from app.db import create_engine
from tests.integration.conftest import DATABASE_URL


async def test_no_prepared_statement_stays_on_the_connection() -> None:
    # Supabase's Transaction pooler may run the next transaction on another connection.
    engine = create_engine(Settings(_env_file=None, database_url=DATABASE_URL))
    async with engine.connect() as conn:
        for number in range(3):
            query = text("select cast(:number as int)")
            assert await conn.scalar(query, {"number": number}) == number
            await conn.commit()
        left = await conn.scalars(text("select statement from pg_prepared_statements"))
        assert left.all() == []
    await engine.dispose()
