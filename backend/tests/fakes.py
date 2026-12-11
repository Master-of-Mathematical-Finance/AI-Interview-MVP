"""In-memory stand-in for the database repository, for API unit tests."""

import uuid
from datetime import UTC, datetime

from app.schemas import InterviewMaterial, Question, Session, SessionMode, Track, TurnIn


class FakeRepository:
    def __init__(self) -> None:
        self.tracks: list[Track] = []
        self.questions: list[tuple[Question, set[str]]] = []  # question, track slugs
        self.sessions: dict[uuid.UUID, tuple[uuid.UUID, Session]] = {}  # id -> (owner, session)
        self.turns: dict[uuid.UUID, list[TurnIn]] = {}

    async def list_tracks(self) -> list[Track]:
        return sorted(self.tracks, key=lambda t: t.name)

    async def list_questions(
        self, *, track_slug: str | None, topic: str | None, difficulty: int | None
    ) -> list[Question]:
        return [
            q
            for q, slugs in self.questions
            if (track_slug is None or track_slug in slugs)
            and (topic is None or q.topic == topic)
            and (difficulty is None or q.difficulty == difficulty)
        ]

    async def track_exists(self, track_id: uuid.UUID) -> bool:
        return any(t.id == track_id for t in self.tracks)

    async def create_session(
        self, *, user_id: uuid.UUID, track_id: uuid.UUID, mode: SessionMode
    ) -> Session:
        session = Session(
            id=uuid.uuid4(),
            track_id=track_id,
            mode=mode,
            status="active",
            started_at=datetime.now(UTC),
            ended_at=None,
        )
        self.sessions[session.id] = (user_id, session)
        self.turns[session.id] = []
        return session

    async def get_session(self, *, user_id: uuid.UUID, session_id: uuid.UUID) -> Session | None:
        owner, session = self.sessions.get(session_id, (None, None))
        return session if owner == user_id else None

    async def add_turns(self, *, session_id: uuid.UUID, turns: list[TurnIn]) -> int:
        self.turns[session_id].extend(turns)
        return len(turns)

    async def get_interview_material(self, *, session_id: uuid.UUID) -> InterviewMaterial:
        _, session = self.sessions[session_id]
        track = next(t for t in self.tracks if t.id == session.track_id)
        questions = [q for q, slugs in self.questions if track.slug in slugs]
        return InterviewMaterial(track=track, questions=questions)
