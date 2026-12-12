"""API request and response models."""

import uuid
from datetime import datetime
from typing import Annotated, Literal

from pydantic import AfterValidator, BaseModel, ConfigDict, Field, StringConstraints

SessionMode = Literal["voice", "text"]
QuestionSource = Literal["interview", "mock", "brainteaser", "practice"]
# The question bank's categories, plus the brain teasers.
Topic = Literal[
    "behavioral", "markets", "finance", "investments", "quant", "coding", "brainteasers"
]
SessionStatus = Literal["active", "completed", "scored", "failed"]
TurnSpeaker = Literal["interviewer", "candidate"]


class Track(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    slug: str
    name: str
    kind: Literal["role", "firm", "topic"]
    description: str | None
    position: int = 0
    question_count: int = 0


class Question(BaseModel):
    """A question as shown to students: no reference answer or rubric."""

    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    topic: str
    difficulty: int | None
    prompt: str
    slug: str | None = None
    source: QuestionSource = "practice"
    # Where an interview question was asked.
    firm: str | None = None
    role: str | None = None
    round: str | None = None
    # Brain teasers: a short name, a hint and the worked solution (HTML with $maths$).
    title: str | None = None
    hint: str | None = None
    solution: str | None = None


class CatalogSummary(BaseModel):
    """Public counts for the home page."""

    interview_questions: int
    brain_teasers: int
    firms: list[str]


class Profile(BaseModel):
    id: uuid.UUID
    email: str
    display_name: str | None = None
    cohort: str | None = None


class QuestionMark(BaseModel):
    question_id: uuid.UUID
    solved: bool
    saved: bool
    solved_at: datetime | None
    saved_at: datetime | None


class QuestionMarkUpdate(BaseModel):
    """Leave a field out to keep its current value."""

    model_config = ConfigDict(extra="forbid")

    solved: bool | None = None
    saved: bool | None = None


def _clean_lines(items: list[str]) -> list[str]:
    return [item.strip() for item in items if item.strip()]


ShortText = Annotated[str, StringConstraints(strip_whitespace=True, max_length=200)]


class SubmissionCreate(BaseModel):
    """A question a student was asked, sent in for review."""

    model_config = ConfigDict(extra="forbid")

    title: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=200)]
    prompt: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=5000)]
    topic: Topic
    firm: Annotated[str, StringConstraints(strip_whitespace=True, min_length=1, max_length=200)]
    role: ShortText | None = None
    round: Annotated[str, StringConstraints(strip_whitespace=True, max_length=100)] | None = None
    difficulty: Literal["easy", "medium", "hard"] | None = None
    solution: Annotated[str, StringConstraints(strip_whitespace=True, max_length=10_000)] | None = (
        None
    )
    follow_ups: Annotated[
        list[Annotated[str, StringConstraints(max_length=500)]],
        Field(max_length=10),
        AfterValidator(_clean_lines),
    ] = []
    year_asked: Annotated[int, Field(ge=2000, le=2100)] | None = None
    cohort: Annotated[str, StringConstraints(strip_whitespace=True, max_length=40)] | None = None
    anonymous: bool = True


class Submission(BaseModel):
    id: uuid.UUID
    status: Literal["pending", "accepted", "rejected"]
    created_at: datetime


MAX_DRILL_QUESTIONS = 5


def _unique(ids: list[uuid.UUID]) -> list[uuid.UUID]:
    if len(set(ids)) != len(ids):
        raise ValueError("question_ids must not repeat")
    return ids


class SessionCreate(BaseModel):
    track_id: uuid.UUID
    mode: SessionMode = "voice"
    # A focused drill on these questions, in this order. Empty: the track's default set.
    question_ids: Annotated[
        list[uuid.UUID], Field(max_length=MAX_DRILL_QUESTIONS), AfterValidator(_unique)
    ] = []


class Session(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    track_id: uuid.UUID
    mode: SessionMode
    status: SessionStatus
    started_at: datetime
    ended_at: datetime | None
    question_ids: list[uuid.UUID] = []


class TurnIn(BaseModel):
    speaker: TurnSpeaker
    content: Annotated[str, Field(min_length=1, max_length=20_000)]
    question_id: uuid.UUID | None = None


class TurnsCreate(BaseModel):
    turns: Annotated[list[TurnIn], Field(min_length=1, max_length=100)]


class TurnsCreated(BaseModel):
    count: int


class InterviewMaterial(BaseModel):
    """What the interviewer is told about a session: its track and questions."""

    track: Track
    questions: list[Question]


class RealtimeSecret(BaseModel):
    client_secret: str
    expires_at: int
    model: str
    # The browser Realtime SDK re-sends instructions and voice in session.update,
    # so it needs the same values the secret was minted with. They hold no
    # reference answers or rubrics (InterviewMaterial carries neither).
    instructions: str
    voice: str


class ScoringQuestion(Question):
    """A question with the private material used for scoring (never sent to browsers)."""

    reference_answer: str | None
    rubric: list[str]


class ScoringMaterial(BaseModel):
    track: Track
    questions: list[ScoringQuestion]


Score = Annotated[float, Field(ge=0, le=10)]


class QuestionScore(BaseModel):
    question_id: uuid.UUID | None
    topic: Annotated[str, Field(min_length=1)]
    score: Score
    strengths: str
    improvements: str


class FeedbackDraft(BaseModel):
    """What the scoring model returns, validated before it is stored."""

    overall_score: Score
    summary: Annotated[str, Field(min_length=1)]
    question_scores: list[QuestionScore]
    next_steps: list[str]


class Feedback(FeedbackDraft):
    session_id: uuid.UUID
    model: str
    created_at: datetime


class ProgressPoint(BaseModel):
    session_id: uuid.UUID
    track_name: str
    started_at: datetime
    overall_score: float
    # The session's average score per topic, for per-topic trends over time.
    topic_scores: dict[str, float] = {}


class TopicProgress(BaseModel):
    topic: str
    average_score: float
    attempts: int


class Progress(BaseModel):
    sessions: list[ProgressPoint]
    topics: list[TopicProgress]
