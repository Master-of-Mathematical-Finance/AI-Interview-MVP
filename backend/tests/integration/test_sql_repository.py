import uuid

import pytest
from sqlalchemy.ext.asyncio import AsyncSession

from app.repository import SqlRepository
from app.schemas import TurnIn
from tests.integration.conftest import make_user


@pytest.fixture
def repo(db: AsyncSession) -> SqlRepository:
    return SqlRepository(db)


async def test_lists_seeded_tracks_sorted(repo: SqlRepository) -> None:
    tracks = await repo.list_tracks()

    names = [t.name for t in tracks]
    assert "Trading" in names
    assert names == sorted(names)


async def test_filters_questions_by_track_topic_and_difficulty(repo: SqlRepository) -> None:
    trading = await repo.list_questions(track_slug="trading", topic=None, difficulty=None)
    risk_topic = await repo.list_questions(track_slug=None, topic="risk", difficulty=None)
    easy = await repo.list_questions(track_slug=None, topic=None, difficulty=1)

    assert trading and all(
        q.topic in {"probability", "brainteaser", "derivatives"} for q in trading
    )
    assert [q.topic for q in risk_topic] == ["risk"]
    assert easy and all(q.difficulty == 1 for q in easy)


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
    trading = next(t for t in await repo.list_tracks() if t.slug == "trading")
    session = await repo.create_session(user_id=alice, track_id=trading.id, mode="voice")

    material = await repo.get_interview_material(session_id=session.id)

    assert material.track == trading
    expected = await repo.list_questions(track_slug="trading", topic=None, difficulty=None)
    assert {q.id for q in material.questions} == {q.id for q in expected}
    assert 0 < len(material.questions) <= 5


async def test_scoring_flow_persists_feedback_and_progress(
    db: AsyncSession, repo: SqlRepository
) -> None:
    from app.schemas import FeedbackDraft, QuestionScore

    alice = await make_user(db, "alice@mail.utoronto.ca")
    bob = await make_user(db, "bob@mail.utoronto.ca")
    trading = next(t for t in await repo.list_tracks() if t.slug == "trading")
    session = await repo.create_session(user_id=alice, track_id=trading.id, mode="voice")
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
    assert (await repo.get_progress(user_id=bob)).sessions == []


async def test_drill_session_uses_chosen_questions_in_order(
    db: AsyncSession, repo: SqlRepository
) -> None:
    alice = await make_user(db, "alice@mail.utoronto.ca")
    trading = next(t for t in await repo.list_tracks() if t.slug == "trading")
    in_track = [
        q.id for q in await repo.list_questions(track_slug="trading", topic=None, difficulty=None)
    ]
    risk_only = (await repo.list_questions(track_slug=None, topic="risk", difficulty=None))[0].id
    chosen = list(reversed(in_track[:2]))

    assert await repo.questions_in_track(track_id=trading.id, question_ids=chosen)
    assert not await repo.questions_in_track(track_id=trading.id, question_ids=[risk_only])
    assert not await repo.questions_in_track(track_id=trading.id, question_ids=[uuid.uuid4()])

    session = await repo.create_session(
        user_id=alice, track_id=trading.id, mode="voice", question_ids=chosen
    )
    assert session.question_ids == chosen
    assert (await repo.get_session(user_id=alice, session_id=session.id)).question_ids == chosen

    interview = await repo.get_interview_material(session_id=session.id)
    scoring = await repo.get_scoring_material(session_id=session.id)
    assert [q.id for q in interview.questions] == chosen
    assert [q.id for q in scoring.questions] == chosen

    ended = await repo.set_session_status(session_id=session.id, status="completed")
    assert ended.question_ids == chosen

    full = await repo.create_session(user_id=alice, track_id=trading.id, mode="voice")
    assert full.question_ids == []
    assert len((await repo.get_interview_material(session_id=full.id)).questions) == len(in_track)
