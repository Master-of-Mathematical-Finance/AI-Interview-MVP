"""A reservation whose statement fails and whose rollback then stalls (#117)."""

import asyncio
import uuid

import pytest
from sqlalchemy.exc import DBAPIError

from app import repository
from app.repository import SqlRepository, VoiceCallTimeoutError


class Cancelled(Exception):
    """Postgres' query_canceled (statement_timeout), as the driver reports it."""

    sqlstate = "57014"


class NoRow:
    def scalar(self) -> None:
        return None


class StallingRollback:
    """A database whose reservation times out and whose rollback never answers."""

    def __init__(self) -> None:
        self.invalidated = False

    async def execute(self, statement: object, params: object = None) -> object:
        if "retry_after" in str(statement):  # the reservation itself
            raise DBAPIError(str(statement), None, Cancelled("canceling statement"))
        return NoRow()  # its limits, and the attempt it records

    async def rollback(self) -> None:
        await asyncio.Event().wait()  # the connection stalled

    async def invalidate(self) -> None:
        self.invalidated = True


async def test_a_stalled_rollback_after_a_cancelled_reservation_is_bounded(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(repository, "VOICE_CALL_SECONDS", 0.05)
    db = StallingRollback()
    repo = SqlRepository(db)  # type: ignore[arg-type]

    async with asyncio.timeout(2):  # the route answers 503 well before this
        with pytest.raises(VoiceCallTimeoutError):
            await repo.reserve_voice_call(
                session_id=uuid.uuid4(),
                user_id=uuid.uuid4(),
                per_session=6,
                per_user=20,
                attempts_per_user=60,
            )
    assert db.invalidated  # the stalled connection is dropped, not reused
