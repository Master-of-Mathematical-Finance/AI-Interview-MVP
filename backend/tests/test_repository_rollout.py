"""The API deployed before #113's migration has run: only #87's functions exist."""

import uuid
from types import SimpleNamespace

import pytest
from sqlalchemy.exc import DBAPIError

from app.repository import SqlRepository


class Missing(Exception):
    """Postgres' undefined_function, as the driver reports it."""

    sqlstate = "42883"


class PreMigrationDatabase:
    """A database with reserve_voice_call (#87) and none of the functions #113 and #148 add."""

    def __init__(self) -> None:
        self.statements: list[str] = []
        self.commits = 0

    def _run(self, statement: object) -> None:
        sql = str(statement)
        self.statements.append(sql)
        if any(
            f in sql
            for f in ("reserve_pending_voice_call", "hold_voice_call", "record_voice_call_attempt")
        ):
            raise DBAPIError(sql, None, Missing("function does not exist"))

    async def execute(self, statement: object, params: object = None) -> object:
        self._run(statement)
        if "reserve_voice_call" in str(statement):
            return SimpleNamespace(one=lambda: SimpleNamespace(call_id=7, retry_after=None))
        return None

    async def scalar(self, statement: object, params: object = None) -> object:
        self._run(statement)
        return None

    async def commit(self) -> None:
        self.commits += 1

    async def rollback(self) -> None:
        pass

    async def invalidate(self) -> None:
        pass


async def test_without_the_pending_functions_a_call_is_reserved_held_the_old_way() -> None:
    db = PreMigrationDatabase()
    repo = SqlRepository(db)  # type: ignore[arg-type]
    reservation = await repo.reserve_voice_call(
        session_id=uuid.uuid4(),
        user_id=uuid.uuid4(),
        per_session=6,
        per_user=20,
        attempts_per_user=40,
    )
    assert reservation.call_id == 7 and reservation.retry_after is None
    assert reservation.held  # made by the older function
    called = [s for s in db.statements if "reserve_" in s]
    assert "reserve_pending_voice_call" in called[0]  # the new function is tried first
    assert "public.reserve_voice_call(" in called[1]  # then the one that exists
    assert db.commits == 1
    # reserve_voice_call records the call held from the start: the route hands
    # it over with no hold. A hold's missing function is a failure, never taken
    # to mean the call is held.
    with pytest.raises(DBAPIError):
        await repo.hold_voice_call(call_id=7)


async def test_a_reservation_by_the_pending_function_is_not_made_held() -> None:
    db = PreMigrationDatabase()
    db.statements.clear()

    async def execute(statement: object, params: object = None) -> object:
        db.statements.append(str(statement))
        return SimpleNamespace(
            one=lambda: SimpleNamespace(call_id=8, retry_after=None), scalar=lambda: None
        )

    db.execute = execute  # type: ignore[method-assign]
    reservation = await SqlRepository(db).reserve_voice_call(  # type: ignore[arg-type]
        session_id=uuid.uuid4(),
        user_id=uuid.uuid4(),
        per_session=6,
        per_user=20,
        attempts_per_user=40,
    )
    assert reservation.call_id == 8 and not reservation.held
