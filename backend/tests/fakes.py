"""In-memory stand-in for the database repository, for API unit tests."""

import uuid
from datetime import UTC, datetime

from app.schemas import (
    Feedback,
    FeedbackDraft,
    InterviewMaterial,
    Progress,
    ProgressPoint,
    Question,
    ScoringMaterial,
    ScoringQuestion,
    Session,
    SessionMode,
    SessionStatus,
    TopicProgress,
    Track,
    TurnIn,
)


class FakeRepository:
    def __init__(self) -> None:
        self.tracks: list[Track] = []
        self.questions: list[tuple[Question, set[str]]] = []  # question, track slugs
        self.sessions: dict[uuid.UUID, tuple[uuid.UUID, Session]] = {}  # id -> (owner, session)
        self.turns: dict[uuid.UUID, list[TurnIn]] = {}
        self.feedback: dict[uuid.UUID, Feedback] = {}
        self.reference_answers: dict[uuid.UUID, tuple[str | None, list[str]]] = {}
        self.session_questions: dict[uuid.UUID, list[uuid.UUID]] = {}
        self.events: list[str] = []

    async def release(self) -> None:
        self.events.append("release")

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

    async def questions_in_track(
        self, *, track_id: uuid.UUID, question_ids: list[uuid.UUID]
    ) -> bool:
        track = next(t for t in self.tracks if t.id == track_id)
        in_track = {q.id for q, slugs in self.questions if track.slug in slugs}
        return set(question_ids) <= in_track

    async def create_session(
        self,
        *,
        user_id: uuid.UUID,
        track_id: uuid.UUID,
        mode: SessionMode,
        question_ids: list[uuid.UUID] | None = None,
    ) -> Session:
        session = Session(
            id=uuid.uuid4(),
            track_id=track_id,
            mode=mode,
            status="active",
            started_at=datetime.now(UTC),
            ended_at=None,
            question_ids=list(question_ids or []),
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
        if session.question_ids:
            by_id = {q.id: q for q, _ in self.questions}
            questions = [by_id[qid] for qid in session.question_ids]
        else:
            questions = [q for q, slugs in self.questions if track.slug in slugs]
        return InterviewMaterial(track=track, questions=questions)

    async def set_session_status(self, *, session_id: uuid.UUID, status: SessionStatus) -> Session:
        owner, session = self.sessions[session_id]
        ended_at = session.ended_at or (datetime.now(UTC) if status != "active" else None)
        updated = session.model_copy(update={"status": status, "ended_at": ended_at})
        self.sessions[session_id] = (owner, updated)
        return updated

    async def get_scoring_material(self, *, session_id: uuid.UUID) -> ScoringMaterial:
        material = await self.get_interview_material(session_id=session_id)
        return ScoringMaterial(
            track=material.track,
            questions=[
                ScoringQuestion(
                    **q.model_dump(),
                    reference_answer=self.reference_answers.get(q.id, (None, []))[0],
                    rubric=self.reference_answers.get(q.id, (None, []))[1],
                )
                for q in material.questions
            ],
        )

    async def get_transcript(self, *, session_id: uuid.UUID) -> list[TurnIn]:
        return list(self.turns[session_id])

    async def save_feedback(
        self, *, session_id: uuid.UUID, draft: FeedbackDraft, model: str
    ) -> Feedback:
        feedback = Feedback(
            session_id=session_id, model=model, created_at=datetime.now(UTC), **draft.model_dump()
        )
        self.feedback[session_id] = feedback
        await self.set_session_status(session_id=session_id, status="scored")
        return feedback

    async def get_feedback(self, *, session_id: uuid.UUID) -> Feedback | None:
        return self.feedback.get(session_id)

    async def get_progress(self, *, user_id: uuid.UUID) -> Progress:
        points = []
        topics: dict[str, list[float]] = {}
        for session_id, (owner, session) in self.sessions.items():
            feedback = self.feedback.get(session_id)
            if owner != user_id or feedback is None:
                continue
            track = next(t for t in self.tracks if t.id == session.track_id)
            per_topic: dict[str, list[float]] = {}
            for qs in feedback.question_scores:
                per_topic.setdefault(qs.topic, []).append(qs.score)
            points.append(
                ProgressPoint(
                    session_id=session_id,
                    track_name=track.name,
                    started_at=session.started_at,
                    overall_score=feedback.overall_score,
                    topic_scores={t: round(sum(v) / len(v), 2) for t, v in per_topic.items()},
                )
            )
            for qs in feedback.question_scores:
                topics.setdefault(qs.topic, []).append(qs.score)
        points.sort(key=lambda p: p.started_at)
        return Progress(
            sessions=points,
            topics=[
                TopicProgress(topic=t, average_score=round(sum(v) / len(v), 2), attempts=len(v))
                for t, v in sorted(topics.items())
            ],
        )
