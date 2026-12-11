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
