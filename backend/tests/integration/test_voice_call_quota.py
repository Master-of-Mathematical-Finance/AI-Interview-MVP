"""The voice-call caps hold across API processes (#86).

Each `SqlRepository` here has its own engine and connections, like two workers or
replicas. These tests commit (the reservation must be visible to the other
process), so they create their own student and delete it afterwards.
"""

import asyncio
import uuid
from collections.abc import AsyncIterator

import pytest
from sqlalchemy import text
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncEngine, AsyncSession, create_async_engine

from app import repository
from app.repository import InterviewNotActiveError, SqlRepository, VoiceCallTimeoutError
from tests.integration.conftest import DATABASE_URL


@pytest.fixture
async def engines() -> AsyncIterator[list[AsyncEngine]]:
    assert DATABASE_URL
    engines = [create_async_engine(DATABASE_URL) for _ in range(2)]
    yield engines
    for engine in engines:
        await engine.dispose()


@pytest.fixture
async def interview(engines: list[AsyncEngine]) -> AsyncIterator[tuple[uuid.UUID, uuid.UUID]]:
    """A committed student and interview, removed (with their calls) afterwards."""
    user_id, session_id = uuid.uuid4(), uuid.uuid4()
    async with engines[0].begin() as conn:
        await conn.execute(
            text("insert into auth.users (id, email) values (:id, :email)"),
            {"id": user_id, "email": f"quota-{user_id}@mail.utoronto.ca"},
        )
        await conn.execute(
            text("""
                insert into public.interview_sessions (id, user_id, track_id)
                values (:id, :user_id, (select id from public.tracks order by position limit 1))
                """),
            {"id": session_id, "user_id": user_id},
        )
    try:
        yield user_id, session_id
    finally:
        async with engines[0].begin() as conn:
            await conn.execute(text("delete from auth.users where id = :id"), {"id": user_id})


async def reserve(engine: AsyncEngine, user_id: uuid.UUID, session_id: uuid.UUID):
    async with AsyncSession(engine) as db:
        return await SqlRepository(db).reserve_voice_call(
            session_id=session_id,
            user_id=user_id,
            per_session=3,
            per_user=10,
            attempts_per_user=100,
        )


async def test_two_processes_share_one_hint_cap(engines, interview) -> None:
    user_id, session_id = interview
    async with engines[0].connect() as conn:
        questions = (await conn.scalars(text("select id from public.questions limit 12"))).all()

    async def ask(engine: AsyncEngine, question_id: uuid.UUID):
        async with AsyncSession(engine) as db:
            return await SqlRepository(db).reserve_hint(
                user_id=user_id, session_id=session_id, question_id=question_id, per_hour=3
            )

    # Two clicks on one question, one in each process: only one of them writes it.
    same = await asyncio.gather(*(ask(engine, questions[0]) for engine in engines))
    assert sorted((r.id is not None, r.pending) for r in same) == [(False, True), (True, False)]
    results = await asyncio.gather(
        *(ask(engines[n % 2], question) for n, question in enumerate(questions[1:]))
    )
    assert sum(r.id is not None for r in results) == 2


async def test_two_processes_share_one_cap(engines, interview) -> None:
    user_id, session_id = interview
    # Twelve concurrent attempts, split over both "processes".
    results = await asyncio.gather(
        *(reserve(engines[n % 2], user_id, session_id) for n in range(12))
    )
    granted = [r for r in results if r.call_id is not None]
    refused = [r for r in results if r.call_id is None]
    assert len(granted) == 3
    # Pending reservations (none held yet): a slot frees up if one lapses unheld.
    assert all(r.retry_after and 110 <= r.retry_after <= 120 for r in refused)

    # A restart (a fresh engine) still sees the calls.
    fresh = create_async_engine(DATABASE_URL or "")
    try:
        assert (await reserve(fresh, user_id, session_id)).call_id is None
    finally:
        await fresh.dispose()


async def test_two_processes_share_the_student_cap_across_interviews(engines, interview) -> None:
    user_id, first = interview
    sessions = [first]
    async with engines[0].begin() as conn:
        for _ in range(3):
            session_id = uuid.uuid4()
            await conn.execute(
                text("""
                    insert into public.interview_sessions (id, user_id, track_id)
                    values (:id, :user_id, (select id from public.tracks order by position limit 1))
                    """),
                {"id": session_id, "user_id": user_id},
            )
            sessions.append(session_id)

    async def attempt(engine: AsyncEngine, session_id: uuid.UUID):
        async with AsyncSession(engine) as db:
            return await SqlRepository(db).reserve_voice_call(
                session_id=session_id,
                user_id=user_id,
                per_session=3,
                per_user=5,
                attempts_per_user=100,
            )

    # Four interviews could take 3 calls each (12), but the student may take 5.
    results = await asyncio.gather(*(attempt(engines[n % 2], sessions[n % 4]) for n in range(16)))
    granted = [r for r in results if r.call_id is not None]
    assert len(granted) == 5
    assert all(r.retry_after for r in results if r.call_id is None)
    async with engines[1].connect() as conn:
        count = await conn.scalar(
            text("select count(*) from public.voice_calls where user_id = :u"), {"u": user_id}
        )
    assert count == 5

    # A restart (a fresh engine) still sees the student's calls, on any interview.
    fresh = create_async_engine(DATABASE_URL or "")
    try:
        for session_id in sessions:
            assert (await attempt(fresh, session_id)).call_id is None
    finally:
        await fresh.dispose()


async def test_a_released_call_frees_its_slot_for_every_process(engines, interview) -> None:
    user_id, session_id = interview
    taken = [await reserve(engines[0], user_id, session_id) for _ in range(3)]
    assert (await reserve(engines[1], user_id, session_id)).call_id is None

    async with AsyncSession(engines[0]) as db:
        await SqlRepository(db).release_voice_call(call_id=taken[0].call_id or 0)
    assert (await reserve(engines[1], user_id, session_id)).call_id is not None


async def test_an_interview_cannot_be_deleted_while_its_call_is_being_recorded(
    engines, interview
) -> None:
    user_id, session_id = interview
    async with engines[0].connect() as reserving, engines[1].connect() as deleting:
        # The reservation is under way (its transaction still open)...
        await reserving.begin()
        result = await reserving.execute(
            text("select call_id from public.reserve_pending_voice_call(:s, :u, 3, 10)"),
            {"s": session_id, "u": user_id},
        )
        assert result.scalar() is not None
        # ...so deleting the interview from another process has to wait for it.
        await deleting.begin()
        await deleting.execute(text("set local lock_timeout = '200ms'"))
        with pytest.raises(DBAPIError, match="lock timeout"):
            await deleting.execute(
                text("delete from public.interview_sessions where id = :s"), {"s": session_id}
            )
        await deleting.rollback()
        await reserving.commit()


async def test_reserving_outside_read_committed_is_refused(engines, interview) -> None:
    user_id, session_id = interview
    async with engines[0].connect() as conn:
        conn = await conn.execution_options(isolation_level="REPEATABLE READ")
        with pytest.raises(DBAPIError, match="READ COMMITTED"):
            await conn.execute(
                text("select call_id from public.reserve_pending_voice_call(:s, :u, 3, 10)"),
                {"s": session_id, "u": user_id},
            )


async def complete(conn, session_id: uuid.UUID) -> None:
    await conn.execute(
        text("update public.interview_sessions set status = 'completed' where id = :s"),
        {"s": session_id},
    )


async def test_a_finished_interview_cannot_reserve_a_call(engines, interview) -> None:
    user_id, session_id = interview
    async with engines[0].begin() as conn:
        await complete(conn, session_id)
    with pytest.raises(InterviewNotActiveError):
        await reserve(engines[1], user_id, session_id)
    # The refusal left the connection usable and recorded nothing.
    async with engines[1].connect() as conn:
        count = await conn.scalar(
            text("select count(*) from public.voice_calls where session_id = :s"),
            {"s": session_id},
        )
    assert count == 0


async def test_an_interview_cannot_finish_while_its_call_is_being_recorded(
    engines, interview
) -> None:
    user_id, session_id = interview
    async with engines[0].connect() as reserving, engines[1].connect() as finishing:
        await reserving.begin()
        result = await reserving.execute(
            text("select call_id from public.reserve_pending_voice_call(:s, :u, 3, 10)"),
            {"s": session_id, "u": user_id},
        )
        assert result.scalar() is not None
        # Completing the interview from another process waits for the reservation...
        await finishing.begin()
        await finishing.execute(text("set local lock_timeout = '200ms'"))
        with pytest.raises(DBAPIError, match="lock timeout"):
            await complete(finishing, session_id)
        await finishing.rollback()
        await reserving.commit()
    # ...and once it has finished, the next reservation is refused.
    async with engines[1].begin() as conn:
        await complete(conn, session_id)
    with pytest.raises(InterviewNotActiveError):
        await reserve(engines[0], user_id, session_id)


async def confirm(engine: AsyncEngine, session_id: uuid.UUID) -> bool:
    async with AsyncSession(engine) as db:
        return await SqlRepository(db).confirm_voice_call(session_id=session_id)


async def test_an_interview_completed_after_its_call_was_reserved_is_seen_when_the_call_opens(
    engines, interview
) -> None:
    user_id, session_id = interview
    reservation = await reserve(engines[0], user_id, session_id)
    assert reservation.call_id is not None
    # Right after the reservation commits, another process completes the interview...
    async with engines[1].begin() as conn:
        await complete(conn, session_id)
    # ...so once OpenAI has opened the call, the route sees it and hangs up.
    assert await confirm(engines[0], session_id) is False


async def test_a_completion_in_progress_when_the_call_opens_is_waited_for(
    engines, interview
) -> None:
    user_id, session_id = interview
    await reserve(engines[0], user_id, session_id)
    async with engines[1].connect() as finishing:
        await finishing.begin()
        await complete(finishing, session_id)  # not committed yet
        confirming = asyncio.create_task(confirm(engines[0], session_id))
        await asyncio.sleep(0.3)
        assert not confirming.done()  # it waits for the completion...
        await finishing.commit()
        assert await asyncio.wait_for(confirming, 5) is False  # ...and sees it


async def test_a_call_that_opens_while_the_interview_is_active_is_confirmed(
    engines, interview
) -> None:
    user_id, session_id = interview
    await reserve(engines[0], user_id, session_id)
    assert await confirm(engines[0], session_id) is True
    # Confirming holds nothing: the interview can still be completed.
    async with engines[1].begin() as conn:
        await conn.execute(text("set local lock_timeout = '1s'"))
        await complete(conn, session_id)


async def test_a_reservation_whose_commit_lands_but_reports_failure_is_released(
    engines, interview
) -> None:
    """The commit succeeds, then the connection fails before acknowledging it:
    no OpenAI request was sent, so the stored call is deleted again (on a
    connection of its own) and the slot isn't spent."""
    user_id, session_id = interview
    async with AsyncSession(engines[0]) as db:
        commit = db.commit

        async def lands_then_fails() -> None:
            await commit()
            raise ConnectionResetError("the acknowledgement was lost")

        db.commit = lands_then_fails  # type: ignore[method-assign]
        with pytest.raises(ConnectionResetError):
            await SqlRepository(db).reserve_voice_call(
                session_id=session_id,
                user_id=user_id,
                per_session=3,
                per_user=10,
                attempts_per_user=100,
            )
    async with engines[1].connect() as conn:
        stored = await conn.scalar(
            text("select count(*) from public.voice_calls where session_id = :id"),
            {"id": session_id},
        )
    assert stored == 0
    # The slot is free: the cap still allows three.
    granted = [await reserve(engines[1], user_id, session_id) for _ in range(4)]
    assert [r.call_id is not None for r in granted] == [True, True, True, False]


async def test_a_reservation_held_up_by_a_lock_past_the_deadline_gives_up_recording_nothing(
    engines, interview, monkeypatch: pytest.MonkeyPatch
) -> None:
    """Another transaction holds the student's lock: the reservation is cancelled
    in the database at the deadline, not left waiting, and records nothing."""
    user_id, session_id = interview
    monkeypatch.setattr(repository, "VOICE_CALL_SECONDS", 0.3)
    async with engines[1].begin() as holder:
        await holder.execute(
            text("select pg_advisory_xact_lock(hashtextextended('voice_calls:' || :u, 0))"),
            {"u": str(user_id)},
        )
        began = asyncio.get_running_loop().time()
        with pytest.raises(VoiceCallTimeoutError):
            await reserve(engines[0], user_id, session_id)
        assert asyncio.get_running_loop().time() - began < 3
    async with engines[1].connect() as conn:
        stored = await conn.scalar(
            text("select count(*) from public.voice_calls where session_id = :id"),
            {"id": session_id},
        )
    assert stored == 0


async def test_a_release_held_up_by_a_lock_past_the_deadline_gives_up(
    engines, interview, monkeypatch: pytest.MonkeyPatch
) -> None:
    user_id, session_id = interview
    granted = await reserve(engines[0], user_id, session_id)
    assert granted.call_id is not None
    monkeypatch.setattr(repository, "VOICE_CALL_SECONDS", 0.3)
    async with engines[1].begin() as holder:
        await holder.execute(
            text("select id from public.voice_calls where id = :id for update"),
            {"id": granted.call_id},
        )
        began = asyncio.get_running_loop().time()
        async with AsyncSession(engines[0]) as db:
            with pytest.raises(DBAPIError):
                await SqlRepository(db).release_voice_call(call_id=granted.call_id)
        assert asyncio.get_running_loop().time() - began < 3


async def test_a_release_whose_commit_fails_can_be_tried_again_in_a_fresh_transaction(
    engines, interview
) -> None:
    user_id, session_id = interview
    granted = await reserve(engines[0], user_id, session_id)
    assert granted.call_id is not None
    async with AsyncSession(engines[0]) as db:
        commit = db.commit
        failures = [ConnectionResetError("the acknowledgement was lost")]

        async def fails_once() -> None:
            if failures:
                raise failures.pop()
            await commit()

        db.commit = fails_once  # type: ignore[method-assign]
        repo = SqlRepository(db)
        with pytest.raises(ConnectionResetError):
            await repo.release_voice_call(call_id=granted.call_id)
        await repo.release_voice_call(call_id=granted.call_id)  # the retry, same session
    async with engines[1].connect() as conn:
        stored = await conn.scalar(
            text("select count(*) from public.voice_calls where id = :id"), {"id": granted.call_id}
        )
    assert stored == 0


async def test_a_reservation_whose_commit_stalls_is_a_timeout_and_frees_its_slot(
    engines, interview, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The commit doesn't return within the deadline: its outcome is unknown, so
    the call is deleted on a fresh connection and the caller hears a timeout
    (the route's 503), not a bare error."""
    user_id, session_id = interview
    monkeypatch.setattr(repository, "VOICE_CALL_SECONDS", 0.3)
    async with AsyncSession(engines[0]) as db:
        commit = db.commit

        async def stalls() -> None:
            await commit()  # it lands...
            await asyncio.Event().wait()  # ...but its acknowledgement never comes

        db.commit = stalls  # type: ignore[method-assign]
        with pytest.raises(VoiceCallTimeoutError):
            await SqlRepository(db).reserve_voice_call(
                session_id=session_id,
                user_id=user_id,
                per_session=3,
                per_user=10,
                attempts_per_user=100,
            )
    async with engines[1].connect() as conn:
        stored = await conn.scalar(
            text("select count(*) from public.voice_calls where session_id = :id"),
            {"id": session_id},
        )
    assert stored == 0


async def test_a_reservation_still_committing_when_its_cleanup_starts_is_still_freed(
    engines, interview, monkeypatch: pytest.MonkeyPatch
) -> None:
    """The commit times out while it is still in flight: the cleanup's delete
    can't see the uncommitted call yet. It waits for the reservation's
    transaction to end (the student's advisory lock), so a commit that lands
    after the cleanup began is still deleted."""
    user_id, session_id = interview
    monkeypatch.setattr(repository, "VOICE_CALL_SECONDS", 0.5)
    landed: list[asyncio.Task[None]] = []
    async with AsyncSession(engines[0]) as db:
        commit = db.commit

        async def lands_late() -> None:
            await asyncio.sleep(0.7)  # after the 0.5 s deadline: the cleanup is under way
            await commit()

        async def stalls() -> None:
            landed.append(asyncio.create_task(lands_late()))
            await asyncio.Event().wait()  # no acknowledgement in time

        db.commit = stalls  # type: ignore[method-assign]
        with pytest.raises(VoiceCallTimeoutError):
            await SqlRepository(db).reserve_voice_call(
                session_id=session_id,
                user_id=user_id,
                per_session=3,
                per_user=10,
                attempts_per_user=100,
            )
        await landed[0]
    async with engines[1].connect() as conn:
        stored = await conn.scalar(
            text("select count(*) from public.voice_calls where session_id = :id"),
            {"id": session_id},
        )
    assert stored == 0


def stalling(db: AsyncSession, marker: str) -> None:
    """Makes the session's statement containing `marker` stall, as a connection
    that stops answering mid-statement (not a lock the database times out)."""
    execute = db.execute

    async def stalls(statement, *args, **kwargs):  # type: ignore[no-untyped-def]
        if marker in str(statement):
            await asyncio.Event().wait()
        return await execute(statement, *args, **kwargs)

    db.execute = stalls  # type: ignore[method-assign]


async def test_a_reservation_whose_statement_stalls_gives_up_in_time_recording_nothing(
    engines, interview, monkeypatch: pytest.MonkeyPatch
) -> None:
    user_id, session_id = interview
    monkeypatch.setattr(repository, "VOICE_CALL_SECONDS", 0.2)
    async with AsyncSession(engines[0]) as db:
        stalling(db, "reserve_pending_voice_call")
        async with asyncio.timeout(5):  # the API's own deadline, not this one, ends it
            with pytest.raises(VoiceCallTimeoutError):
                await SqlRepository(db).reserve_voice_call(
                    session_id=session_id,
                    user_id=user_id,
                    per_session=3,
                    per_user=10,
                    attempts_per_user=100,
                )
    async with engines[1].connect() as conn:
        stored = await conn.scalar(
            text("select count(*) from public.voice_calls where session_id = :id"),
            {"id": session_id},
        )
    assert stored == 0


async def test_a_release_whose_statement_stalls_gives_up_in_time_and_a_retry_frees_it(
    engines, interview, monkeypatch: pytest.MonkeyPatch
) -> None:
    user_id, session_id = interview
    async with AsyncSession(engines[0]) as db:
        granted = await SqlRepository(db).reserve_voice_call(
            session_id=session_id,
            user_id=user_id,
            per_session=3,
            per_user=10,
            attempts_per_user=100,
        )
    assert granted.call_id is not None
    monkeypatch.setattr(repository, "VOICE_CALL_SECONDS", 0.2)
    async with AsyncSession(engines[0]) as db:
        stalling(db, "delete from public.voice_calls")
        async with asyncio.timeout(5):
            with pytest.raises(TimeoutError):
                await SqlRepository(db).release_voice_call(call_id=granted.call_id)
    async with AsyncSession(engines[0]) as db:  # the route's next try
        await SqlRepository(db).release_voice_call(call_id=granted.call_id)
    async with engines[1].connect() as conn:
        stored = await conn.scalar(
            text("select count(*) from public.voice_calls where id = :id"), {"id": granted.call_id}
        )
    assert stored == 0


async def lapse(engine, call_id: int) -> None:
    """Moves a call's pending window into the past, as if its two minutes passed."""
    async with engine.begin() as conn:
        await conn.execute(
            text(
                "update public.voice_calls"
                " set pending_until = clock_timestamp() - interval '1 second'"
                " where id = :id and pending_until is not null"
            ),
            {"id": call_id},
        )


async def test_a_refused_call_whose_release_never_lands_stops_counting_once_it_lapses(
    engines, interview
) -> None:
    """OpenAI refused the call and the database was down for every release try
    (nothing more was written): the reservation stops counting by itself, with
    no worker left to retry, while a held call keeps counting."""
    user_id, session_id = interview
    async with AsyncSession(engines[0]) as db:
        refused = await SqlRepository(db).reserve_voice_call(
            session_id=session_id,
            user_id=user_id,
            per_session=1,
            per_user=10,
            attempts_per_user=100,
        )
    assert refused.call_id is not None
    async with AsyncSession(engines[1]) as db:  # another worker, after a restart
        blocked = await SqlRepository(db).reserve_voice_call(
            session_id=session_id,
            user_id=user_id,
            per_session=1,
            per_user=10,
            attempts_per_user=100,
        )
    assert blocked.call_id is None and blocked.retry_after is not None
    assert blocked.retry_after <= 120  # it waits for the reservation's window, not an hour
    await lapse(engines[0], refused.call_id)
    async with AsyncSession(engines[1]) as db:
        repo = SqlRepository(db)
        opened = await repo.reserve_voice_call(
            session_id=session_id,
            user_id=user_id,
            per_session=1,
            per_user=10,
            attempts_per_user=100,
        )
        assert opened.call_id is not None
        assert await repo.hold_voice_call(call_id=opened.call_id)  # OpenAI opened this one
    await lapse(engines[0], opened.call_id)  # nothing to lapse: it is held
    async with AsyncSession(engines[1]) as db:
        still = await SqlRepository(db).reserve_voice_call(
            session_id=session_id,
            user_id=user_id,
            per_session=1,
            per_user=10,
            attempts_per_user=100,
        )
    assert still.call_id is None
    assert still.retry_after is not None and still.retry_after > 3500  # held for its hour


async def test_a_late_hold_of_a_lapsed_reservation_is_refused_and_the_cap_holds(
    engines, interview
) -> None:
    """A worker stalled past its reservation's window: another call took the
    slot meanwhile, so the late hold says no (the route hangs that call up)
    and only one call counts against the cap of one."""
    user_id, session_id = interview
    async with AsyncSession(engines[0]) as db:
        stalled = await SqlRepository(db).reserve_voice_call(
            session_id=session_id,
            user_id=user_id,
            per_session=1,
            per_user=10,
            attempts_per_user=100,
        )
    assert stalled.call_id is not None
    await lapse(engines[0], stalled.call_id)
    async with AsyncSession(engines[1]) as db:
        repo = SqlRepository(db)
        other = await repo.reserve_voice_call(
            session_id=session_id,
            user_id=user_id,
            per_session=1,
            per_user=10,
            attempts_per_user=100,
        )
        assert other.call_id is not None
        assert await repo.hold_voice_call(call_id=other.call_id) is True
    async with AsyncSession(engines[0]) as db:
        assert await SqlRepository(db).hold_voice_call(call_id=stalled.call_id) is False
    async with engines[0].connect() as conn:
        counting = await conn.scalar(
            text(
                "select count(*) from public.voice_calls where user_id = :user"
                " and (pending_until is null or pending_until > clock_timestamp())"
            ),
            {"user": user_id},
        )
    assert counting == 1


async def test_refused_attempts_count_and_hit_their_own_cap(
    engines: list[AsyncEngine], interview: tuple[uuid.UUID, uuid.UUID]
) -> None:
    """#91: a call OpenAI refuses gives its slot back, but its attempt stays."""
    user_id, session_id = interview

    async def attempt():
        async with AsyncSession(engines[0]) as db:
            return await SqlRepository(db).reserve_voice_call(
                session_id=session_id,
                user_id=user_id,
                per_session=3,
                per_user=10,
                attempts_per_user=2,
            )

    for _ in range(2):
        granted = await attempt()
        assert granted.call_id is not None
        async with AsyncSession(engines[1]) as db:
            await SqlRepository(db).release_voice_call(call_id=granted.call_id)  # refused upstream

    capped = await attempt()
    assert capped.call_id is None and 3500 < capped.retry_after <= 3600
    async with engines[0].connect() as conn:
        calls, attempts = (
            await conn.execute(
                text("""
                    select (select count(*) from public.voice_calls where user_id = :id),
                           (select count(*) from public.voice_call_attempts where user_id = :id)
                    """),
                {"id": user_id},
            )
        ).one()
    assert (calls, attempts) == (0, 2)


async def test_two_processes_cannot_both_take_the_last_attempt(
    engines: list[AsyncEngine], interview: tuple[uuid.UUID, uuid.UUID]
) -> None:
    user_id, first_session = interview
    second_session = uuid.uuid4()
    async with engines[0].begin() as conn:
        await conn.execute(
            text("""
                insert into public.interview_sessions (id, user_id, track_id)
                values (:id, :user_id, (select id from public.tracks order by position limit 1))
                """),
            {"id": second_session, "user_id": user_id},
        )

    async def attempt(db: AsyncSession, session_id: uuid.UUID):
        return await SqlRepository(db).reserve_voice_call(
            session_id=session_id, user_id=user_id, per_session=3, per_user=10, attempts_per_user=1
        )

    committing, may_commit = asyncio.Event(), asyncio.Event()
    async with AsyncSession(engines[0]) as db, AsyncSession(engines[1]) as other:
        commit = db.commit

        async def commits_when_told() -> None:
            committing.set()
            await may_commit.wait()
            await commit()

        db.commit = commits_when_told  # type: ignore[method-assign]
        first = asyncio.create_task(attempt(db, first_session))
        await asyncio.wait_for(committing.wait(), 5)
        second = asyncio.create_task(attempt(other, second_session))
        await asyncio.sleep(0.3)
        assert not second.done()  # it waits for the first, whose attempt isn't committed yet
        may_commit.set()
        granted, refused = await asyncio.gather(first, second)

    assert granted.call_id is not None
    assert refused.call_id is None and refused.retry_after > 0
    async with engines[0].connect() as conn:
        attempts = await conn.scalar(
            text("select count(*) from public.voice_call_attempts where user_id = :id"),
            {"id": user_id},
        )
    assert attempts == 1


async def test_a_call_the_call_caps_refuse_is_not_an_attempt(
    engines: list[AsyncEngine], interview: tuple[uuid.UUID, uuid.UUID]
) -> None:
    user_id, session_id = interview
    async with AsyncSession(engines[0]) as db:
        repo = SqlRepository(db)
        assert (
            await repo.reserve_voice_call(
                session_id=session_id,
                user_id=user_id,
                per_session=1,
                per_user=10,
                attempts_per_user=5,
            )
        ).call_id is not None
        refused = await repo.reserve_voice_call(
            session_id=session_id, user_id=user_id, per_session=1, per_user=10, attempts_per_user=5
        )
    assert refused.call_id is None and refused.retry_after
    async with engines[0].connect() as conn:
        attempts = await conn.scalar(
            text("select count(*) from public.voice_call_attempts where user_id = :id"),
            {"id": user_id},
        )
    assert attempts == 1
