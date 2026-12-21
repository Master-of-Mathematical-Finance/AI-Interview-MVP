"""How SqlRepository.reserve_voice_call applies the attempt cap (#91), on a fake database."""

import asyncio
import uuid
from types import SimpleNamespace

import pytest
from sqlalchemy.exc import DBAPIError

from app import repository
from app.repository import SqlRepository, VoiceCallTimeoutError


class Missing(Exception):
    """Postgres' undefined_function, as the driver reports it."""

    sqlstate = "42883"


class Database:
    """Answers the attempt and reservation functions as told, and records what ran."""

    def __init__(self, *, attempt_retry=None, call_id=7, attempts_exist=True) -> None:
        self.attempt_retry = attempt_retry
        self.call_id = call_id
        self.attempts_exist = attempts_exist
        self.statements: list[str] = []
        self.commits = 0
        self.rollbacks = 0

    async def execute(self, statement: object, params: object = None) -> object:
        sql = str(statement)
        self.statements.append(sql)
        if "record_voice_call_attempt" in sql:
            if not self.attempts_exist:
                raise DBAPIError(sql, None, Missing("function does not exist"))
            return SimpleNamespace(scalar=lambda: self.attempt_retry)
        if "reserve_pending_voice_call" in sql:
            retry = None if self.call_id else 120
            return SimpleNamespace(
                one=lambda: SimpleNamespace(call_id=self.call_id, retry_after=retry)
            )
        return None

    async def commit(self) -> None:
        self.commits += 1

    async def rollback(self) -> None:
        self.rollbacks += 1

    async def invalidate(self) -> None:
        pass

    def ran(self, name: str) -> bool:
        return any(name in s for s in self.statements)


async def reserve(db: Database):
    return await SqlRepository(db).reserve_voice_call(  # type: ignore[arg-type]
        session_id=uuid.uuid4(),
        user_id=uuid.uuid4(),
        per_session=6,
        per_user=20,
        attempts_per_user=40,
    )


async def test_an_attempt_is_recorded_with_the_call_it_reserves() -> None:
    db = Database()
    reservation = await reserve(db)
    assert reservation.call_id == 7
    assert db.ran("record_voice_call_attempt") and db.ran("reserve_pending_voice_call")
    assert db.commits == 1


async def test_at_the_attempt_cap_nothing_is_reserved_or_recorded() -> None:
    db = Database(attempt_retry=1800)
    reservation = await reserve(db)
    assert (reservation.call_id, reservation.retry_after) == (None, 1800)
    assert not db.ran("reserve_pending_voice_call")
    assert db.commits == 0 and db.rollbacks == 1


async def test_a_call_the_call_caps_refuse_records_no_attempt() -> None:
    # Nothing is forwarded to OpenAI, so it isn't an attempt.
    db = Database(call_id=None)
    reservation = await reserve(db)
    assert (reservation.call_id, reservation.retry_after) == (None, 120)
    assert db.commits == 0 and db.rollbacks == 1


@pytest.mark.parametrize("refusal", [{"call_id": None}, {"attempt_retry": 1800}])
async def test_a_refusal_whose_rollback_stalls_gives_up_in_time(
    monkeypatch: pytest.MonkeyPatch, refusal: dict[str, int | None]
) -> None:
    monkeypatch.setattr(repository, "VOICE_CALL_SECONDS", 0.05)
    monkeypatch.setattr(repository, "_app_deadline", lambda: 0.05)
    db = Database(**refusal)
    invalidated = []

    async def stalls() -> None:
        await asyncio.sleep(60)

    async def invalidate() -> None:
        invalidated.append(True)

    db.rollback = stalls  # type: ignore[method-assign]
    db.invalidate = invalidate  # type: ignore[method-assign]
    async with asyncio.timeout(2):  # the repository's own deadline, not this one, ends it
        with pytest.raises(VoiceCallTimeoutError):
            await reserve(db)
    assert invalidated  # the connection is dropped, and its locks with it


async def test_before_the_attempts_migration_calls_are_reserved_without_the_cap() -> None:
    db = Database(attempts_exist=False)
    reservation = await reserve(db)
    assert reservation.call_id == 7
    assert db.ran("reserve_pending_voice_call")
    assert db.commits == 1
