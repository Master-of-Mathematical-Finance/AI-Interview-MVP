import asyncio
import uuid

import pytest
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

from app.repository import (
    DEFAULT_INTERVIEW_QUESTIONS,
    DuplicateQuestionError,
    InterviewNotActiveError,
    SqlRepository,
    SubmissionLimitError,
)
from app.schemas import Question, SubmissionCreate, TurnIn
from tests.integration.conftest import DATABASE_URL, make_user


@pytest.fixture
def repo(db: AsyncSession) -> SqlRepository:
    return SqlRepository(db)


async def test_filters_questions_by_track_topic_and_difficulty(repo: SqlRepository) -> None:
    quant = await repo.list_questions(track_slug="quant", topic=None, difficulty=None)
    markets = await repo.list_questions(track_slug=None, topic="markets", difficulty=None)
    easy = await repo.list_questions(track_slug=None, topic=None, difficulty=1)

    assert len(quant) == 109 and all(q.topic == "quant" for q in quant)
    assert len(markets) == 31 and all(q.topic == "markets" for q in markets)
    assert easy and all(q.difficulty == 1 and q.topic == "brainteasers" for q in easy)


async def test_session_lifecycle_and_ownership(db: AsyncSession, repo: SqlRepository) -> None:
    alice = await make_user(db, "alice@mail.utoronto.ca")
    bob = await make_user(db, "bob@mail.utoronto.ca")
    track = (await repo.list_tracks())[0]

    assert await repo.track_exists(track.id)
    assert not await repo.track_exists(uuid.uuid4())

    session = await repo.create_session(user_id=alice, track_id=track.id, mode="voice")
    assert session.status == "active"

    assert await repo.get_session(user_id=alice, session_id=session.id) == session
    assert await repo.get_session(user_id=bob, session_id=session.id) is None

    count = await repo.add_turns(
        user_id=alice,
        session_id=session.id,
        turns=[
            TurnIn(speaker="interviewer", content="Q?"),
            TurnIn(speaker="candidate", content="A."),
        ],
    )
    assert count == 2


async def test_interview_material_has_track_questions_in_order(
    db: AsyncSession, repo: SqlRepository
) -> None:
    alice = await make_user(db, "alice@mail.utoronto.ca")
    quant = next(t for t in await repo.list_tracks() if t.slug == "quant")
    session = await repo.create_session(user_id=alice, track_id=quant.id, mode="voice")

    material = await repo.get_interview_material(session_id=session.id)

    assert material.track.id == quant.id
    expected = await repo.list_questions(track_slug="quant", topic=None, difficulty=None)
    assert {q.id for q in material.questions} <= {q.id for q in expected}
    assert 0 < len(material.questions) <= 5


async def test_scoring_flow_persists_feedback_and_progress(
    db: AsyncSession, repo: SqlRepository
) -> None:
    from app.schemas import FeedbackDraft, QuestionScore

    alice = await make_user(db, "alice@mail.utoronto.ca")
    bob = await make_user(db, "bob@mail.utoronto.ca")
    teasers = next(t for t in await repo.list_tracks() if t.slug == "brainteasers")
    session = await repo.create_session(user_id=alice, track_id=teasers.id, mode="voice")
    await repo.add_turns(
        user_id=alice,
        session_id=session.id,
        turns=[
            TurnIn(speaker="interviewer", content="Q1"),
            TurnIn(speaker="candidate", content="A1"),
        ],
    )

    material = await repo.get_scoring_material(session_id=session.id)
    assert material.questions and all(q.reference_answer for q in material.questions)
    assert all(q.rubric for q in material.questions)
    interview = await repo.get_interview_material(session_id=session.id)
    assert [q.id for q in material.questions] == [q.id for q in interview.questions]

    transcript = await repo.get_transcript(session_id=session.id)
    assert [(t.speaker, t.content) for t in transcript] == [
        ("interviewer", "Q1"),
        ("candidate", "A1"),
    ]

    ended = await repo.set_session_status(session_id=session.id, status="completed")
    assert ended.status == "completed" and ended.ended_at is not None

    question = material.questions[0]
    draft = FeedbackDraft(
        overall_score=6.5,
        summary="Fine",
        question_scores=[
            QuestionScore(
                question_id=question.id,
                topic=question.topic,
                score=6.5,
                strengths="s",
                improvements="i",
            )
        ],
        next_steps=["Practise"],
    )
    saved = await repo.save_feedback(session_id=session.id, draft=draft, model="gpt-5.5")
    assert saved.overall_score == 6.5
    assert (await repo.get_session(user_id=alice, session_id=session.id)).status == "scored"

    # Re-scoring replaces the row instead of failing on the unique constraint.
    rescored = await repo.save_feedback(
        session_id=session.id, draft=draft.model_copy(update={"overall_score": 8.0}), model="m2"
    )
    assert rescored.overall_score == 8.0
    assert (await repo.get_feedback(session_id=session.id)).model == "m2"

    progress = await repo.get_progress(user_id=alice)
    assert [p.overall_score for p in progress.sessions] == [8.0]
    assert [p.topic_scores for p in progress.sessions] == [{question.topic: 6.5}]
    assert [(t.topic, t.average_score, t.attempts) for t in progress.topics] == [
        (question.topic, 6.5, 1)
    ]
    # No question was tagged on the candidate's turn, so none counts as answered.
    assert [(p.question_count, p.answered_count) for p in progress.sessions] == [
        (len(material.questions), 0)
    ]
    assert (await repo.get_progress(user_id=bob)).sessions == []


async def test_no_turn_is_saved_once_the_interview_has_ended(
    db: AsyncSession, repo: SqlRepository
) -> None:
    alice = await make_user(db, "alice@mail.utoronto.ca")
    track = (await repo.list_tracks())[0]
    session = await repo.create_session(user_id=alice, track_id=track.id, mode="voice")
    turns = [TurnIn(speaker="candidate", content="Six.")]
    first, late = uuid.uuid4(), uuid.uuid4()
    assert (
        await repo.add_turns(user_id=alice, session_id=session.id, turns=turns, batch_id=first) == 1
    )
    await repo.set_session_status(session_id=session.id, status="completed")

    with pytest.raises(InterviewNotActiveError):
        await repo.add_turns(user_id=alice, session_id=session.id, turns=turns, batch_id=late)
    assert not await repo.has_batch(session_id=session.id, batch_id=late)
    # Nor in another student's interview, even a batch it has.
    bob = await make_user(db, "bob@mail.utoronto.ca")
    with pytest.raises(InterviewNotActiveError):
        await repo.add_turns(user_id=bob, session_id=session.id, turns=turns, batch_id=first)
    # A retry of the one that landed still reads as stored.
    assert (
        await repo.add_turns(user_id=alice, session_id=session.id, turns=turns, batch_id=first) == 0
    )
    assert len(await repo.get_transcript(session_id=session.id)) == 1


async def test_unanswered_questions_dont_lower_progress(
    db: AsyncSession, repo: SqlRepository
) -> None:
    from app.schemas import FeedbackDraft, QuestionScore

    alice = await make_user(db, "alice@mail.utoronto.ca")
    track = next(t for t in await repo.list_tracks() if t.slug == "brainteasers")

    async def report(*scores: tuple[str, float, bool]) -> None:
        session = await repo.create_session(user_id=alice, track_id=track.id, mode="voice")
        await repo.save_feedback(
            session_id=session.id,
            draft=FeedbackDraft(
                overall_score=max((score for _, score, _ in scores), default=0),
                summary="Fine",
                question_scores=[
                    QuestionScore(
                        question_id=None,
                        topic=topic,
                        score=score,
                        strengths="",
                        improvements="",
                        answered=answered,
                    )
                    for topic, score, answered in scores
                ],
                next_steps=[],
            ),
            model="m",
        )

    await report(("quant", 8.0, True), ("quant", 0, False), ("markets", 0, False))
    await report(("quant", 0, False))  # nothing answered: no score to track

    progress = await repo.get_progress(user_id=alice)
    assert [(p.overall_score, p.topic_scores) for p in progress.sessions] == [(8.0, {"quant": 8.0})]
    assert [(t.topic, t.average_score, t.attempts) for t in progress.topics] == [("quant", 8.0, 1)]


async def test_drill_session_uses_chosen_questions_in_order(
    db: AsyncSession, repo: SqlRepository
) -> None:
    alice = await make_user(db, "alice@mail.utoronto.ca")
    quant = next(t for t in await repo.list_tracks() if t.slug == "quant")
    in_track = [
        q.id for q in await repo.list_questions(track_slug="quant", topic=None, difficulty=None)
    ]
    risk_only = (await repo.list_questions(track_slug=None, topic="markets", difficulty=None))[0].id
    chosen = list(reversed(in_track[:2]))

    assert await repo.questions_in_track(track_id=quant.id, question_ids=chosen)
    assert not await repo.questions_in_track(track_id=quant.id, question_ids=[risk_only])
    assert not await repo.questions_in_track(track_id=quant.id, question_ids=[uuid.uuid4()])

    session = await repo.create_session(
        user_id=alice, track_id=quant.id, mode="voice", question_ids=chosen
    )
    assert session.question_ids == chosen
    assert (await repo.get_session(user_id=alice, session_id=session.id)).question_ids == chosen

    interview = await repo.get_interview_material(session_id=session.id)
    scoring = await repo.get_scoring_material(session_id=session.id)
    assert [q.id for q in interview.questions] == chosen
    assert [q.id for q in scoring.questions] == chosen

    ended = await repo.set_session_status(session_id=session.id, status="completed")
    assert ended.question_ids == chosen

    full = await repo.create_session(user_id=alice, track_id=quant.id, mode="voice")
    assert full.question_ids == []
    default_set = (await repo.get_interview_material(session_id=full.id)).questions
    assert len(default_set) == min(len(in_track), DEFAULT_INTERVIEW_QUESTIONS)


async def test_tracks_are_topic_tracks_in_order_with_counts(repo: SqlRepository) -> None:
    tracks = await repo.list_tracks()

    assert [(t.slug, t.question_count) for t in tracks] == [
        ("mixed", 494),
        ("behavioral", 83),
        ("markets", 31),
        ("finance", 171),
        ("investments", 31),
        ("quant", 109),
        ("coding", 44),
        ("brainteasers", 25),
    ]


async def test_bank_questions_by_source_in_file_order(repo: SqlRepository) -> None:
    asked = await repo.list_questions(
        track_slug=None, topic=None, difficulty=None, sources=["interview"]
    )
    teasers = await repo.list_questions(
        track_slug=None, topic=None, difficulty=None, sources=["brainteaser"]
    )

    assert len(asked) == 297 and asked[0].slug == "iq-aon-001"
    assert (asked[0].firm, asked[0].role, asked[0].round) == (
        "AON",
        "Intern, Client Consulting",
        "Round 1",
    )
    assert len(teasers) == 25 and teasers[0].title == "The 100 lockers"
    assert teasers[0].solution and teasers[0].hint
    assert teasers[0].follow_ups == ["Which lockers have been toggled exactly twice?"]
    assert sum(1 for t in teasers if t.follow_ups) == 24
    assert all(q.follow_ups == [] for q in asked)


async def test_catalog_summary_counts_the_bank(repo: SqlRepository) -> None:
    summary = await repo.catalog_summary()

    assert (summary.interview_questions, summary.brain_teasers) == (297, 25)
    assert len(summary.firms) == 21
    assert summary.firms == sorted(summary.firms, key=str.casefold)


async def test_profile_and_marks(db: AsyncSession, repo: SqlRepository) -> None:
    from sqlalchemy import text

    from app.schemas import QuestionMarkUpdate

    alice = await make_user(db, "alice@mail.utoronto.ca")
    bob = await make_user(db, "bob@mail.utoronto.ca")
    await db.execute(
        text("update public.profiles set display_name = 'Alice', cohort = 'MMF 27' where id = :id"),
        {"id": alice},
    )
    profile = await repo.get_profile(user_id=alice, email="alice@mail.utoronto.ca")
    assert (profile.display_name, profile.cohort) == ("Alice", "MMF 27")

    question = (
        await repo.list_questions(
            track_slug=None, topic=None, difficulty=None, sources=["interview"]
        )
    )[0]
    assert await repo.question_exists(question.id)
    assert not await repo.question_exists(uuid.uuid4())

    solved = await repo.set_mark(
        user_id=alice, question_id=question.id, update=QuestionMarkUpdate(solved=True)
    )
    both = await repo.set_mark(
        user_id=alice, question_id=question.id, update=QuestionMarkUpdate(saved=True)
    )
    assert solved.solved and not solved.saved
    assert both.solved and both.saved and both.solved_at == solved.solved_at
    assert [m.question_id for m in await repo.list_marks(user_id=alice)] == [question.id]
    assert await repo.list_marks(user_id=bob) == []

    await repo.set_mark(
        user_id=alice,
        question_id=question.id,
        update=QuestionMarkUpdate(solved=False, saved=False),
    )
    assert await repo.list_marks(user_id=alice) == []


def submission(**change) -> SubmissionCreate:
    sent = {"title": "HH", "prompt": "Flips until HH?", "topic": "quant", "firm": "RBC"}
    return SubmissionCreate(**(sent | change))


async def bank(repo: SqlRepository, track: str | None = None) -> list[Question]:
    return await repo.list_questions(
        track_slug=track, topic=None, difficulty=None, sources=["interview"]
    )


async def test_a_submitted_question_joins_the_bank(db: AsyncSession, repo: SqlRepository) -> None:
    alice = await make_user(db, "alice@mail.utoronto.ca")
    before = await repo.catalog_summary()
    created = await repo.create_submission(
        user_id=alice,
        submission=submission(
            role="Quant Intern",
            round="Superday",
            difficulty="hard",
            solution="Six.",
            follow_ups=["HT?"],
        ),
        per_day=10,
    )

    assert created.status == "accepted"
    listed = await bank(repo)
    [question] = [q for q in listed if q.id == created.id]
    assert question.model_dump(exclude={"id"}) == {
        "topic": "quant",
        "difficulty": 5,
        "prompt": "Flips until HH?",
        "slug": None,
        "source": "interview",
        "firm": "RBC",
        "role": "Quant Intern",
        "round": "Superday",
        "title": "HH",
        "hint": None,
        "solution": None,
        "follow_ups": ["HT?"],
    }
    # With its firm's other questions, so the bank shows one RBC heading.
    places = [i for i, q in enumerate(listed) if q.firm == "RBC"]
    assert places == list(range(places[0], places[-1] + 1))
    after = await repo.catalog_summary()
    assert after.interview_questions == before.interview_questions + 1
    assert after.firms == before.firms
    # Drawn for its topic and Mixed, and no other.
    for track in await repo.list_tracks():
        pool = await repo.askable_track_question_ids(track.id)
        assert (created.id in pool) == (track.slug in ("quant", "mixed")), track.slug
        if track.slug == "quant":
            assert pool[-1] == created.id  # last: a track's first questions stay as they were

    # The submission is kept, and the answer nobody checked stays in it.
    kept = (
        await db.execute(
            text(
                "select user_id, status, solution from public.question_submissions where id = :id"
            ),
            {"id": created.id},
        )
    ).one()
    assert tuple(kept) == (alice, "accepted", "Six.")
    private = await db.execute(
        text("select reference_answer, rubric from public.questions where id = :id"),
        {"id": created.id},
    )
    assert tuple(private.one()) == (None, [])


async def test_a_submissions_firm_joins_the_one_in_the_bank(
    db: AsyncSession, repo: SqlRepository
) -> None:
    alice = await make_user(db, "alice@mail.utoronto.ca")
    before = await repo.catalog_summary()
    for n, firm in enumerate(["  rbc  capital MARKETS ", "New  Street", "new street"]):
        await repo.create_submission(
            user_id=alice, submission=submission(firm=firm, prompt=f"Question {n}?"), per_day=10
        )
    after = await repo.catalog_summary()
    assert set(after.firms) - set(before.firms) == {"New Street"}
    firms = [q.firm for q in await bank(repo)]
    assert firms[-2:] == ["New Street", "New Street"]
    assert firms.count("RBC Capital Markets") == 1 + sum(
        q.firm == "RBC Capital Markets" and q.slug is not None for q in await bank(repo)
    )


async def test_the_same_question_for_the_same_firm_is_added_once(
    db: AsyncSession, repo: SqlRepository
) -> None:
    alice = await make_user(db, "alice@mail.utoronto.ca")
    bob = await make_user(db, "bob@mail.utoronto.ca")
    await repo.create_submission(user_id=alice, submission=submission(), per_day=10)
    count = len(await bank(repo))
    with pytest.raises(DuplicateQuestionError):
        await repo.create_submission(
            user_id=bob, submission=submission(prompt="flips  until hh?", firm="rbc"), per_day=10
        )
    assert len(await bank(repo)) == count
    # Another firm may have asked it too.
    await repo.create_submission(user_id=bob, submission=submission(firm="TD"), per_day=10)
    assert len(await bank(repo)) == count + 1


async def test_code_that_differs_only_in_its_spacing_is_another_question(
    db: AsyncSession, repo: SqlRepository
) -> None:
    alice = await make_user(db, "alice@mail.utoronto.ca")
    inside = "What does this print?\nfor i in range(2):\n    print(i)\n    print('done')"
    after = "What does this print?\nfor i in range(2):\n    print(i)\nprint('done')"
    for prompt in (inside, after):
        await repo.create_submission(
            user_id=alice, submission=submission(prompt=prompt), per_day=10
        )
    with pytest.raises(DuplicateQuestionError):
        await repo.create_submission(user_id=alice, submission=submission(prompt=after), per_day=10)


async def test_the_same_question_sent_twice_at_once_is_added_once() -> None:
    # Two requests on their own connections, as two API workers would run them.
    assert DATABASE_URL
    engine = create_async_engine(DATABASE_URL)
    maker = async_sessionmaker(engine, expire_on_commit=False)
    user_id = uuid.uuid4()
    sent = submission(prompt=f"Sent twice at once {user_id}?")
    inserted, release = asyncio.Event(), asyncio.Event()
    sending: list[asyncio.Task] = []
    try:
        async with maker() as setup:
            await setup.execute(
                text("insert into auth.users (id, email) values (:id, :email)"),
                {"id": user_id, "email": f"{user_id}@mail.utoronto.ca"},
            )
            await setup.commit()

        async def first() -> None:
            async with maker() as db:
                commit = db.commit

                async def held_commit() -> None:
                    inserted.set()
                    await release.wait()
                    await commit()

                db.commit = held_commit  # type: ignore[method-assign]
                await SqlRepository(db).create_submission(
                    user_id=user_id, submission=sent, per_day=10
                )

        async def second() -> None:
            async with maker() as db:
                await SqlRepository(db).create_submission(
                    user_id=user_id, submission=sent, per_day=10
                )

        sending.append(saving := asyncio.create_task(first()))
        await asyncio.wait_for(inserted.wait(), 5)
        sending.append(again := asyncio.create_task(second()))
        # The second waits for the first: alone, it would finish well within this.
        done, _ = await asyncio.wait({again}, timeout=1)
        assert not done
        release.set()
        await asyncio.wait_for(saving, 5)
        with pytest.raises(DuplicateQuestionError):
            await asyncio.wait_for(again, 5)
    finally:
        release.set()  # or a failed test would wait for its own open transaction
        await asyncio.gather(*sending, return_exceptions=True)
        async with maker() as cleanup:
            await cleanup.execute(
                text("delete from public.questions where prompt = :prompt"),
                {"prompt": sent.prompt},
            )
            await cleanup.execute(text("delete from auth.users where id = :id"), {"id": user_id})
            await cleanup.commit()
        await engine.dispose()


async def test_a_students_submissions_are_limited_for_a_day(
    db: AsyncSession, repo: SqlRepository
) -> None:
    alice = await make_user(db, "alice@mail.utoronto.ca")
    bob = await make_user(db, "bob@mail.utoronto.ca")
    for n in range(2):
        await repo.create_submission(
            user_id=alice, submission=submission(prompt=f"Question {n}?"), per_day=2
        )
    count = len(await bank(repo))
    with pytest.raises(SubmissionLimitError) as refused:
        await repo.create_submission(user_id=alice, submission=submission(), per_day=2)
    assert 86_000 < refused.value.retry_after <= 86_400
    assert len(await bank(repo)) == count

    await repo.create_submission(user_id=bob, submission=submission(prompt="Bob's?"), per_day=2)
    await db.execute(
        text("update public.question_submissions set created_at = now() - interval '25 hours'")
    )
    await repo.create_submission(user_id=alice, submission=submission(), per_day=2)


async def test_a_question_that_cant_be_published_keeps_no_submission(
    db: AsyncSession, repo: SqlRepository
) -> None:
    alice = await make_user(db, "alice@mail.utoronto.ca")
    await db.execute(
        text(
            "alter table public.questions add constraint no_hh check (prompt <> 'Flips until HH?')"
        )
    )
    await db.commit()
    with pytest.raises(IntegrityError):
        await repo.create_submission(user_id=alice, submission=submission(), per_day=10)
    await db.rollback()
    left = await db.scalar(
        text("select count(*) from public.question_submissions where user_id = :id"), {"id": alice}
    )
    assert left == 0


async def test_twenty_question_session_with_rich_feedback(
    db: AsyncSession, repo: SqlRepository
) -> None:
    from app.schemas import FeedbackDraft, QuestionScore, StarNotes, SubScores

    alice = await make_user(db, "alice@mail.utoronto.ca")
    behavioural = next(t for t in await repo.list_tracks() if t.slug == "behavioral")
    pool = await repo.askable_track_question_ids(behavioural.id)
    listed = await repo.list_questions(track_slug="behavioral", topic=None, difficulty=None)
    unaskable = await note_rows(db)
    assert pool == [q.id for q in listed if q.id not in unaskable]

    chosen = pool[-20:]
    session = await repo.create_session(
        user_id=alice, track_id=behavioural.id, mode="voice", question_ids=chosen
    )
    # All 20 chosen questions, not just the default five.
    assert [
        q.id for q in (await repo.get_interview_material(session_id=session.id)).questions
    ] == chosen
    assert [
        q.id for q in (await repo.get_scoring_material(session_id=session.id)).questions
    ] == chosen

    await repo.add_turns(
        user_id=alice,
        session_id=session.id,
        turns=[
            TurnIn(speaker="interviewer", content="Q1", question_id=chosen[0]),
            TurnIn(speaker="candidate", content="A1", question_id=chosen[0]),
            TurnIn(speaker="candidate", content="A2", question_id=chosen[1]),
        ],
    )
    score = QuestionScore(
        question_id=chosen[0],
        topic="behavioral",
        score=6.0,
        strengths="s",
        improvements="i",
        scores=SubScores(content=6, structure=5, delivery=7, concision=6),
        model_answer="A better answer.",
        star=StarNotes(situation="ok", task="ok", action="ok", result="missing"),
    )
    draft = FeedbackDraft(overall_score=6, summary="s", question_scores=[score], next_steps=[])
    await repo.save_feedback(session_id=session.id, draft=draft, model="m")

    stored = await repo.get_feedback(session_id=session.id)
    assert stored.question_scores == [score]
    point = (await repo.get_progress(user_id=alice)).sessions[0]
    assert (point.question_count, point.answered_count) == (20, 2)


# Saves named by batch are stored once; turns keep their attempt.


async def test_a_batch_is_stored_once_and_turns_keep_their_attempt(
    db: AsyncSession, repo: SqlRepository
) -> None:
    alice = await make_user(db, "alice@mail.utoronto.ca")
    track = (await repo.list_tracks())[0]
    session = await repo.create_session(user_id=alice, track_id=track.id, mode="voice")
    attempt = uuid.uuid4()
    batch = uuid.uuid4()
    turns = [TurnIn(speaker="candidate", content="A.", attempt_id=attempt)]

    assert not await repo.has_batch(session_id=session.id, batch_id=batch)
    assert (
        await repo.add_turns(user_id=alice, session_id=session.id, turns=turns, batch_id=batch) == 1
    )
    assert await repo.has_batch(session_id=session.id, batch_id=batch)
    assert (
        await repo.add_turns(user_id=alice, session_id=session.id, turns=turns, batch_id=batch) == 0
    )
    assert (
        await repo.add_turns(
            user_id=alice, session_id=session.id, turns=turns, batch_id=uuid.uuid4()
        )
        == 1
    )
    assert (
        await repo.add_turns(
            user_id=alice, session_id=session.id, turns=[TurnIn(speaker="candidate", content="B.")]
        )
        == 1
    )

    transcript = await repo.get_transcript(session_id=session.id)
    assert [(t.content, t.attempt_id) for t in transcript] == [
        ("A.", attempt),
        ("A.", attempt),
        ("B.", None),
    ]


async def test_turns_keep_their_kind_and_the_database_refuses_another(
    db: AsyncSession, repo: SqlRepository
) -> None:
    alice = await make_user(db, "alice@mail.utoronto.ca")
    track = (await repo.list_tracks())[0]
    session = await repo.create_session(user_id=alice, track_id=track.id, mode="voice")
    turns = [
        TurnIn(speaker="interviewer", content="Q.", kind="marker"),
        TurnIn(speaker="interviewer", content="Q.", kind="line"),
        TurnIn(speaker="candidate", content="A."),
        TurnIn(speaker="interviewer", content="Explained.", kind="explained"),
        TurnIn(speaker="interviewer", content="Name the states.", kind="hint"),
        TurnIn(speaker="interviewer", content="$E = 6$", kind="point"),
    ]
    assert await repo.add_turns(user_id=alice, session_id=session.id, turns=turns) == 6
    transcript = await repo.get_transcript(session_id=session.id)
    kinds = ["marker", "line", None, "explained", "hint", "point"]
    assert [t.kind for t in transcript] == kinds

    with pytest.raises(IntegrityError):
        await db.execute(
            text(
                "insert into public.session_turns (session_id, speaker, content, kind) "
                "values (:id, 'interviewer', 'Q.', 'question')"
            ),
            {"id": session.id},
        )
    await db.rollback()


async def test_a_failed_save_does_not_record_its_batch(
    db: AsyncSession, repo: SqlRepository
) -> None:
    alice = await make_user(db, "alice@mail.utoronto.ca")
    track = (await repo.list_tracks())[0]
    session = await repo.create_session(user_id=alice, track_id=track.id, mode="voice")
    batch = uuid.uuid4()
    bad = [TurnIn(speaker="candidate", content="A.", question_id=uuid.uuid4())]  # no such question

    with pytest.raises(IntegrityError):
        await repo.add_turns(user_id=alice, session_id=session.id, turns=bad, batch_id=batch)
    await db.rollback()

    good = [TurnIn(speaker="candidate", content="A.")]
    assert (
        await repo.add_turns(user_id=alice, session_id=session.id, turns=good, batch_id=batch) == 1
    )
    assert [t.content for t in await repo.get_transcript(session_id=session.id)] == ["A."]


async def test_concurrent_saves_of_one_batch_store_it_once() -> None:
    # Two requests on their own connections, as two API workers would run them.
    assert DATABASE_URL
    engine = create_async_engine(DATABASE_URL)
    maker = async_sessionmaker(engine, expire_on_commit=False)
    user_id = uuid.uuid4()
    try:
        async with maker() as setup:
            await setup.execute(
                text("insert into auth.users (id, email) values (:id, :email)"),
                {"id": user_id, "email": f"{user_id}@mail.utoronto.ca"},
            )
            await setup.commit()
            track = (await SqlRepository(setup).list_tracks())[0]
            session = await SqlRepository(setup).create_session(
                user_id=user_id, track_id=track.id, mode="voice"
            )
        batch = uuid.uuid4()
        turns = [TurnIn(speaker="candidate", content=f"Turn {i}.") for i in range(3)]

        claimed = asyncio.Event()
        release = asyncio.Event()

        async def first() -> int:
            # Claims the batch and inserts its turns, then holds its transaction open.
            async with maker() as db:
                commit = db.commit

                async def held_commit() -> None:
                    claimed.set()
                    await release.wait()
                    await commit()

                db.commit = held_commit  # type: ignore[method-assign]
                return await SqlRepository(db).add_turns(
                    user_id=user_id, session_id=session.id, turns=turns, batch_id=batch
                )

        async def second() -> int:
            async with maker() as db:
                return await SqlRepository(db).add_turns(
                    user_id=user_id, session_id=session.id, turns=turns, batch_id=batch
                )

        saving = asyncio.create_task(first())
        await asyncio.wait_for(claimed.wait(), 5)
        retrying = asyncio.create_task(second())

        async def waiting_on_a_lock() -> int:
            async with maker() as db:
                return await db.scalar(
                    text(
                        "select count(*) from pg_stat_activity "
                        "where wait_event_type = 'Lock' and query like '%session_turn_batches%'"
                    )
                )

        # The second save is blocked on the first's uncommitted batch row.
        for _ in range(100):
            if await waiting_on_a_lock():
                break
            await asyncio.sleep(0.05)
        assert await waiting_on_a_lock() == 1
        assert not retrying.done()
        release.set()
        counts = [await asyncio.wait_for(saving, 5), await asyncio.wait_for(retrying, 5)]

        assert counts == [3, 0]
        async with maker() as db:
            transcript = await SqlRepository(db).get_transcript(session_id=session.id)
        assert [t.content for t in transcript] == ["Turn 0.", "Turn 1.", "Turn 2."]
    finally:
        async with maker() as cleanup:
            await cleanup.execute(text("delete from auth.users where id = :id"), {"id": user_id})
            await cleanup.commit()
        await engine.dispose()


async def test_late_speech_saved_in_a_later_batch_reads_back_first(
    db: AsyncSession, repo: SqlRepository
) -> None:
    from app.scoring import build_scoring_input

    alice = await make_user(db, "alice@mail.utoronto.ca")
    track = (await repo.list_tracks())[0]
    session = await repo.create_session(user_id=alice, track_id=track.id, mode="voice")
    material = await repo.get_scoring_material(session_id=session.id)
    question = material.questions[0]
    attempt = uuid.uuid4()

    def turn(speaker: str, content: str, began_at: int | None) -> TurnIn:
        return TurnIn(
            speaker=speaker,
            content=content,
            question_id=question.id,
            attempt_id=attempt,
            began_at=began_at,
        )

    await repo.add_turns(
        user_id=alice,
        session_id=session.id,
        turns=[turn("interviewer", "Asked", None), turn("candidate", "Typed.", 1_765_000_002_000)],
        batch_id=uuid.uuid4(),
    )
    await repo.add_turns(
        user_id=alice,
        session_id=session.id,
        turns=[turn("candidate", "Spoken.", 1_765_000_001_000)],
        batch_id=uuid.uuid4(),
    )
    # A turn without a time, as older clients save, keeps its place.
    await repo.add_turns(
        user_id=alice, session_id=session.id, turns=[turn("candidate", "Untimed.", None)]
    )

    transcript = await repo.get_transcript(session_id=session.id)
    assert [(t.content, t.began_at) for t in transcript] == [
        ("Asked", None),
        ("Spoken.", 1_765_000_001_000),
        ("Typed.", 1_765_000_002_000),
        ("Untimed.", None),
    ]
    scoring_input = build_scoring_input(material, transcript)
    assert scoring_input.index("Spoken.") < scoring_input.index("Typed.")


async def note_rows(db: AsyncSession) -> set[uuid.UUID]:
    result = await db.execute(text("select id from public.questions where not askable"))
    return set(result.scalars())


async def test_mock_sets_skip_note_rows_but_the_bank_and_choices_keep_them(
    db: AsyncSession, repo: SqlRepository
) -> None:
    alice = await make_user(db, "alice@mail.utoronto.ca")
    quant = next(t for t in await repo.list_tracks() if t.slug == "quant")
    in_track = [
        q.id for q in await repo.list_questions(track_slug="quant", topic=None, difficulty=None)
    ]
    # Make the first question of the track's default set a note-style row.
    note = in_track[0]
    await db.execute(
        text("update public.questions set askable = false where id = :id"), {"id": note}
    )

    pool = await repo.askable_track_question_ids(quant.id)
    assert note not in pool
    assert not set(pool) & await note_rows(db)

    # POST /sessions stores a full interview's default set from this pool.
    default_set = pool[:DEFAULT_INTERVIEW_QUESTIONS]
    default = await repo.create_session(
        user_id=alice, track_id=quant.id, mode="voice", question_ids=default_set
    )
    interview = await repo.get_interview_material(session_id=default.id)
    scoring = await repo.get_scoring_material(session_id=default.id)
    assert [q.id for q in interview.questions] == default_set
    assert [q.id for q in scoring.questions] == default_set

    # A session from before #89 stored nothing: it keeps the set it was shown.
    old = await repo.create_session(user_id=alice, track_id=quant.id, mode="voice")
    old_set = (await repo.get_scoring_material(session_id=old.id)).questions
    assert [q.id for q in old_set] == in_track[:DEFAULT_INTERVIEW_QUESTIONS]

    # A student who picks it on purpose still gets it.
    chosen = await repo.create_session(
        user_id=alice, track_id=quant.id, mode="voice", question_ids=[note]
    )
    material = await repo.get_interview_material(session_id=chosen.id)
    assert [q.id for q in material.questions] == [note]

    # The bank still lists every question.
    assert note in [
        q.id for q in await repo.list_questions(track_slug="quant", topic=None, difficulty=None)
    ]
    assert note in [
        q.id for q in await repo.list_questions(track_slug=None, topic=None, difficulty=None)
    ]


async def test_a_hint_is_kept_once_per_question_and_counted_per_hour(
    db: AsyncSession, repo: SqlRepository
) -> None:
    alice = await make_user(db, "alice@mail.utoronto.ca")
    bob = await make_user(db, "bob@mail.utoronto.ca")
    track = (await repo.list_tracks())[0]
    session = await repo.create_session(user_id=alice, track_id=track.id, mode="voice")
    question = (await repo.get_interview_material(session_id=session.id)).questions[0]
    other_question = (await repo.get_interview_material(session_id=session.id)).questions[1]
    place = {"session_id": session.id, "question_id": question.id}

    first = await repo.reserve_hint(user_id=alice, per_hour=2, **place)
    # Asked for again meanwhile: not counted, not refused.
    again = await repo.reserve_hint(user_id=alice, per_hour=1, **place)
    assert first.id and again.pending and again.id is None
    await repo.fail_hint(user_id=bob, hint_id=first.id)  # not Bob's to fail
    assert (await repo.reserve_hint(user_id=alice, per_hour=2, **place)).pending
    await repo.fail_hint(user_id=alice, hint_id=first.id)
    second = await repo.reserve_hint(user_id=alice, per_hour=2, **place)
    assert second.id
    assert await repo.get_hint(user_id=alice, **place) is None  # asked for, not written yet
    assert await repo.save_hint(user_id=alice, hint_id=second.id, hint="Name the states.")
    assert not await repo.save_hint(user_id=alice, hint_id=first.id, hint="Too late.")
    assert await repo.get_hint(user_id=alice, **place) == "Name the states."

    assert await repo.get_hint(user_id=bob, **place) is None

    assert (await repo.reserve_hint(user_id=alice, per_hour=9, **place)).pending  # it is there

    place["question_id"] = other_question.id
    refused = await repo.reserve_hint(user_id=alice, per_hour=2, **place)
    assert refused.id is None and 3590 <= refused.retry_after <= 3600
    theirs = await repo.create_session(user_id=bob, track_id=track.id, mode="voice")
    other = await repo.reserve_hint(
        user_id=bob, session_id=theirs.id, question_id=question.id, per_hour=2
    )
    assert other.id

    # A failed one counts for the whole hour.
    await db.execute(
        text("update public.question_hints set requested_at = now() - interval '59 minutes'")
    )
    assert (await repo.reserve_hint(user_id=alice, per_hour=2, **place)).retry_after

    # The wait is for the one that frees a place, also when the cap was lowered.
    aged = "update public.question_hints set requested_at = now() - :age * interval '1 minute'"
    await db.execute(text(f"{aged} where id = :id"), {"age": 50, "id": first.id})
    await db.execute(text(f"{aged} where id = :id"), {"age": 20, "id": second.id})
    waits = [
        (await repo.reserve_hint(user_id=alice, per_hour=cap, **place)).retry_after
        for cap in (2, 1)
    ]
    assert 590 <= waits[0] <= 600 and 2390 <= waits[1] <= 2400

    await db.execute(text(aged), {"age": 61})
    unfinished = await repo.reserve_hint(user_id=alice, per_hour=2, **place)
    assert unfinished.id
    # One whose server died before writing it is given out again once it has lapsed.
    await db.execute(text(f"{aged} where id = :id"), {"age": 2, "id": unfinished.id})
    assert (await repo.reserve_hint(user_id=alice, per_hour=2, **place)).id
