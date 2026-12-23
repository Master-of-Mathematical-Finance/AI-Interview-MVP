"""In-memory stand-in for the database repository, for API unit tests."""

import uuid
from datetime import UTC, datetime

from app.key_store import StoredKey
from app.repository import (
    DuplicateQuestionError,
    InterviewNotActiveError,
    SubmissionLimitError,
    in_spoken_order,
)
from app.schemas import (
    CatalogSummary,
    Feedback,
    FeedbackDraft,
    HintReservation,
    InterviewMaterial,
    Profile,
    Progress,
    ProgressPoint,
    Question,
    QuestionMark,
    QuestionMarkUpdate,
    ScoringMaterial,
    ScoringQuestion,
    Session,
    SessionMode,
    SessionStatus,
    Submission,
    SubmissionCreate,
    TopicProgress,
    Track,
    TurnIn,
    VoiceCallReservation,
)


class FakeRepository:
    def __init__(self) -> None:
        self.tracks: list[Track] = []
        self.questions: list[tuple[Question, set[str]]] = []  # question, track slugs
        self.unaskable: set[uuid.UUID] = set()  # note-style rows, never in a mock set (#89)
        self.sessions: dict[uuid.UUID, tuple[uuid.UUID, Session]] = {}  # id -> (owner, session)
        self.turns: dict[uuid.UUID, list[TurnIn]] = {}
        self.batches: set[tuple[uuid.UUID, uuid.UUID]] = set()
        self.feedback: dict[uuid.UUID, Feedback] = {}
        self.reference_answers: dict[uuid.UUID, tuple[str | None, list[str]]] = {}
        self.session_questions: dict[uuid.UUID, list[uuid.UUID]] = {}
        self.events: list[str] = []
        self.profiles: dict[uuid.UUID, dict] = {}
        # Voice calls in the current window: call id -> (session id, user id). The
        # window itself (expiry, retry time) is tested against Postgres.
        self.voice_calls: dict[int, tuple[uuid.UUID, uuid.UUID]] = {}
        # The calls held (they may have started); the rest are pending
        # reservations, whose lapse is tested against Postgres.
        self.held_calls: set[int] = set()
        # Reservations whose pending window has lapsed: they can no longer be held.
        self.lapsed_calls: set[int] = set()
        self._next_call_id = 1
        # Written hints, and every generation asked for (who, and for what).
        self.hints: dict[tuple[uuid.UUID, uuid.UUID], str] = {}
        self.pending_hints: set[tuple[uuid.UUID, uuid.UUID]] = set()
        self.hint_requests: list[tuple[uuid.UUID, tuple[uuid.UUID, uuid.UUID]]] = []
        # Requests forwarded to OpenAI by student, refused ones included (#91).
        self.attempts: dict[uuid.UUID, int] = {}
        self.marks: dict[tuple[uuid.UUID, uuid.UUID], QuestionMark] = {}  # (user, question)
        self.submissions: list[tuple[uuid.UUID, SubmissionCreate]] = []

    async def release(self) -> None:
        self.events.append("release")

    async def list_tracks(self) -> list[Track]:
        counted = [
            t.model_copy(
                update={"question_count": sum(t.slug in slugs for _, slugs in self.questions)}
            )
            for t in self.tracks
        ]
        return sorted((t for t in counted if t.question_count), key=lambda t: (t.position, t.name))

    async def list_questions(
        self,
        *,
        track_slug: str | None,
        topic: str | None,
        difficulty: int | None,
        sources: list[str] | None = None,
    ) -> list[Question]:
        return [
            q
            for q, slugs in self.questions
            if (track_slug is None or track_slug in slugs)
            and (topic is None or q.topic == topic)
            and (difficulty is None or q.difficulty == difficulty)
            and (not sources or q.source in sources)
        ]

    async def catalog_summary(self) -> CatalogSummary:
        bank = [q for q, _ in self.questions]
        return CatalogSummary(
            interview_questions=sum(q.source == "interview" for q in bank),
            brain_teasers=sum(q.source == "brainteaser" for q in bank),
            firms=sorted(
                {q.firm for q in bank if q.source == "interview" and q.firm}, key=str.casefold
            ),
        )

    async def get_profile(self, *, user_id: uuid.UUID, email: str) -> Profile:
        return Profile(id=user_id, email=email, **self.profiles.get(user_id, {}))

    async def question_exists(self, question_id: uuid.UUID) -> bool:
        return any(q.id == question_id for q, _ in self.questions)

    async def list_marks(self, *, user_id: uuid.UUID) -> list[QuestionMark]:
        return [
            m for (owner, _), m in self.marks.items() if owner == user_id and (m.solved or m.saved)
        ]

    async def set_mark(
        self, *, user_id: uuid.UUID, question_id: uuid.UUID, update: QuestionMarkUpdate
    ) -> QuestionMark:
        now = datetime.now(UTC)
        old = self.marks.get((user_id, question_id))

        def stamp(flag: bool | None, previous: datetime | None) -> datetime | None:
            if flag is None:
                return previous
            return (previous or now) if flag else None

        solved_at = stamp(update.solved, old.solved_at if old else None)
        saved_at = stamp(update.saved, old.saved_at if old else None)
        mark = QuestionMark(
            question_id=question_id,
            solved=solved_at is not None,
            saved=saved_at is not None,
            solved_at=solved_at,
            saved_at=saved_at,
        )
        self.marks[(user_id, question_id)] = mark
        return mark

    async def create_submission(
        self, *, user_id: uuid.UUID, submission: SubmissionCreate, per_day: int
    ) -> Submission:
        # Matching firms and the 24 hours are tested against Postgres.
        if any(q.prompt == submission.prompt for q, _ in self.questions):
            raise DuplicateQuestionError
        if sum(owner == user_id for owner, _ in self.submissions) >= per_day:
            raise SubmissionLimitError(retry_after=3600)
        self.submissions.append((user_id, submission))
        created = Submission(id=uuid.uuid4(), status="accepted", created_at=datetime.now(UTC))
        question = Question(
            id=created.id,
            source="interview",
            difficulty=None,
            **submission.model_dump(
                include={"topic", "prompt", "firm", "role", "round", "title", "follow_ups"}
            ),
        )
        self.questions.append((question, {"mixed", submission.topic}))
        return created

    async def track_exists(self, track_id: uuid.UUID) -> bool:
        return any(t.id == track_id for t in self.tracks)

    async def askable_track_question_ids(self, track_id: uuid.UUID) -> list[uuid.UUID]:
        track = next(t for t in self.tracks if t.id == track_id)
        return [
            q.id
            for q, slugs in self.questions
            if track.slug in slugs and q.id not in self.unaskable
        ]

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

    async def has_batch(self, *, session_id: uuid.UUID, batch_id: uuid.UUID) -> bool:
        return (session_id, batch_id) in self.batches

    async def add_turns(
        self,
        *,
        user_id: uuid.UUID,
        session_id: uuid.UUID,
        turns: list[TurnIn],
        batch_id: uuid.UUID | None = None,
    ) -> int:
        assert self.sessions[session_id][0] == user_id
        if batch_id is not None:
            if (session_id, batch_id) in self.batches:
                return 0
            self.batches.add((session_id, batch_id))
        self.turns[session_id].extend(turns)
        return len(turns)

    async def get_interview_material(self, *, session_id: uuid.UUID) -> InterviewMaterial:
        _, session = self.sessions[session_id]
        track = next(t for t in self.tracks if t.id == session.track_id)
        if session.question_ids:
            by_id = {q.id: q for q, _ in self.questions}
            questions = [by_id[qid] for qid in session.question_ids]
        else:
            questions = [q for q, slugs in self.questions if track.slug in slugs][:5]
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
        return in_spoken_order(self.turns[session_id])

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
            answered = [qs for qs in feedback.question_scores if qs.answered]
            if feedback.question_scores and not answered:
                continue
            track = next(t for t in self.tracks if t.id == session.track_id)
            per_topic: dict[str, list[float]] = {}
            for qs in answered:
                per_topic.setdefault(qs.topic, []).append(qs.score)
            points.append(
                ProgressPoint(
                    session_id=session_id,
                    track_name=track.name,
                    started_at=session.started_at,
                    overall_score=feedback.overall_score,
                    topic_scores={t: round(sum(v) / len(v), 2) for t, v in per_topic.items()},
                    question_count=len(
                        (await self.get_interview_material(session_id=session_id)).questions
                    ),
                    answered_count=len(
                        {
                            t.question_id
                            for t in self.turns[session_id]
                            if t.speaker == "candidate" and t.question_id is not None
                        }
                    ),
                )
            )
            for qs in answered:
                topics.setdefault(qs.topic, []).append(qs.score)
        points.sort(key=lambda p: p.started_at)
        return Progress(
            sessions=points,
            topics=[
                TopicProgress(topic=t, average_score=round(sum(v) / len(v), 2), attempts=len(v))
                for t, v in sorted(topics.items())
            ],
        )

    async def reserve_voice_call(
        self,
        *,
        session_id: uuid.UUID,
        user_id: uuid.UUID,
        per_session: int,
        per_user: int,
        attempts_per_user: int = 40,
    ) -> VoiceCallReservation:
        _, session = self.sessions[session_id]
        if session.status != "active":
            raise InterviewNotActiveError
        if self.attempts.get(user_id, 0) >= attempts_per_user:
            return VoiceCallReservation(retry_after=3600)
        calls = self.voice_calls.values()
        if (
            sum(s == session_id for s, _ in calls) >= per_session
            or sum(u == user_id for _, u in calls) >= per_user
        ):
            return VoiceCallReservation(retry_after=3600)
        self.attempts[user_id] = self.attempts.get(user_id, 0) + 1
        call_id = self._next_call_id
        self._next_call_id += 1
        self.voice_calls[call_id] = (session_id, user_id)
        return VoiceCallReservation(call_id=call_id)

    async def release_voice_call(self, *, call_id: int) -> None:
        self.voice_calls.pop(call_id, None)

    async def hold_voice_call(self, *, call_id: int) -> bool:
        if call_id not in self.voice_calls or call_id in self.lapsed_calls:
            return False
        self.held_calls.add(call_id)
        return True

    async def confirm_voice_call(self, *, session_id: uuid.UUID) -> bool:
        return session_id in self.sessions and self.sessions[session_id][1].status == "active"

    async def get_hint(
        self, *, user_id: uuid.UUID, session_id: uuid.UUID, question_id: uuid.UUID
    ) -> str | None:
        return self.hints.get((session_id, question_id))

    async def reserve_hint(
        self, *, user_id: uuid.UUID, session_id: uuid.UUID, question_id: uuid.UUID, per_hour: int
    ) -> HintReservation:
        place = (session_id, question_id)
        if place in self.hints or place in self.pending_hints:
            return HintReservation(pending=True)
        if sum(owner == user_id for owner, _ in self.hint_requests) >= per_hour:
            return HintReservation(retry_after=3600)
        self.hint_requests.append((user_id, place))
        self.pending_hints.add(place)
        return HintReservation(id=len(self.hint_requests))

    async def save_hint(self, *, user_id: uuid.UUID, hint_id: int, hint: str) -> bool:
        owner, place = self.hint_requests[hint_id - 1]
        assert owner == user_id
        self.pending_hints.discard(place)
        return self.hints.setdefault(place, hint) is hint

    async def fail_hint(self, *, user_id: uuid.UUID, hint_id: int) -> None:
        owner, place = self.hint_requests[hint_id - 1]
        assert owner == user_id
        self.pending_hints.discard(place)


class FakeKeyStore:
    """The keys as the database has them: encrypted."""

    def __init__(self) -> None:
        self.rows: dict[uuid.UUID, StoredKey] = {}

    async def get(self, *, user_id: uuid.UUID) -> StoredKey | None:
        return self.rows.get(user_id)

    async def save(self, *, user_id: uuid.UUID, encrypted_key: str, last_four: str) -> StoredKey:
        self.rows[user_id] = StoredKey(encrypted_key, last_four, datetime.now(UTC))
        return self.rows[user_id]

    async def delete(self, *, user_id: uuid.UUID, encrypted_key: str | None = None) -> None:
        if user_id in self.rows and encrypted_key in (None, self.rows[user_id].encrypted_key):
            del self.rows[user_id]
