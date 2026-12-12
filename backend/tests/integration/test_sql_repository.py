import uuid

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from app.repository import DEFAULT_INTERVIEW_QUESTIONS, SqlRepository
from app.schemas import TurnIn
from tests.integration.conftest import make_user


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


async def test_profile_marks_and_submissions(db: AsyncSession, repo: SqlRepository) -> None:
    from sqlalchemy import text

    from app.schemas import QuestionMarkUpdate, SubmissionCreate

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

    created = await repo.create_submission(
        user_id=alice,
        submission=SubmissionCreate(
            title="HH", prompt="Flips until HH?", topic="quant", firm="RBC", follow_ups=["HT?"]
        ),
    )
    assert created.status == "pending"


async def test_twenty_question_session_with_rich_feedback(
    db: AsyncSession, repo: SqlRepository
) -> None:
    from app.schemas import FeedbackDraft, QuestionScore, StarNotes, SubScores

    alice = await make_user(db, "alice@mail.utoronto.ca")
    behavioural = next(t for t in await repo.list_tracks() if t.slug == "behavioral")
    pool = await repo.track_question_ids(behavioural.id)
    listed = await repo.list_questions(track_slug="behavioral", topic=None, difficulty=None)
    assert pool == [q.id for q in listed]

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
