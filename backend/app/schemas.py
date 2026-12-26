"""API request and response models."""

import uuid
from datetime import datetime
from typing import Annotated, Any, Literal

from pydantic import (
    AfterValidator,
    BaseModel,
    ConfigDict,
    Field,
    StringConstraints,
    model_validator,
)

SessionMode = Literal["voice", "text"]
QuestionSource = Literal["interview", "mock", "brainteaser", "practice"]
# The question bank's categories, plus the brain teasers.
Topic = Literal[
    "behavioral", "markets", "finance", "investments", "quant", "coding", "brainteasers"
]
SessionStatus = Literal["active", "completed", "scored", "failed"]
TurnSpeaker = Literal["interviewer", "candidate"]
# A question's marker (the app's record that it was put), a line said, the app's
# record that the interviewer started explaining the answer, or a hint or key
# point the interviewer put on the board.
TurnKind = Literal["marker", "line", "explained", "hint", "point"]
# What the interviewer writes on the board. It says the same aloud, saved as a line.
BOARD_KINDS = ("hint", "point")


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
    # Questions an interviewer is likely to ask next (brain teasers for now).
    follow_ups: list[str] = []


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
    """A question a student was asked, added to the shared bank."""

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


# A mock interview holds at most this many questions, whether chosen or drawn at random.
MAX_SESSION_QUESTIONS = 20


def _unique(ids: list[uuid.UUID]) -> list[uuid.UUID]:
    if len(set(ids)) != len(ids):
        raise ValueError("question_ids must not repeat")
    return ids


class SessionCreate(BaseModel):
    track_id: uuid.UUID
    mode: SessionMode = "voice"
    # A focused drill on these questions, in this order.
    question_ids: Annotated[
        list[uuid.UUID], Field(max_length=MAX_SESSION_QUESTIONS), AfterValidator(_unique)
    ] = []
    # Or: draw this many distinct questions from the track at random.
    # With neither, the session uses the track's default set.
    question_count: Annotated[int, Field(ge=1, le=MAX_SESSION_QUESTIONS)] | None = None

    @model_validator(mode="after")
    def _one_way_to_choose(self) -> "SessionCreate":
        if self.question_ids and self.question_count is not None:
            raise ValueError("Give question_ids or question_count, not both")
        return self


class Session(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: uuid.UUID
    track_id: uuid.UUID
    mode: SessionMode
    status: SessionStatus
    started_at: datetime
    ended_at: datetime | None
    question_ids: list[uuid.UUID] = []
    # The questions the interviewer will ask, in order (filled in by the API).
    questions: list[Question] = []


class TurnIn(BaseModel):
    speaker: TurnSpeaker
    content: Annotated[str, Field(min_length=1, max_length=20_000)]
    question_id: uuid.UUID | None = None
    # The attempt (one visit to its question) the turn belongs to, so it reads
    # back with that attempt whatever order it was saved in. Without one, the
    # transcript's order separates attempts.
    attempt_id: uuid.UUID | None = None
    # Whether the turn is one of the app's records or a line said. Without one (a
    # turn saved before turns had a kind), a marker is recognised by its text.
    kind: TurnKind | None = None
    # When the turn began, in client ms since the epoch: an attempt's turns read
    # back in this order, whichever batch saved them (#110). None keeps save order.
    began_at: Annotated[int, Field(strict=True, ge=0, le=2**53 - 1)] | None = None


class TurnsCreate(BaseModel):
    turns: Annotated[list[TurnIn], Field(min_length=1, max_length=100)]
    # Names the save: one whose batch the session already stored (a retry after a
    # timeout that had landed) stores nothing.
    batch_id: uuid.UUID | None = None

    @model_validator(mode="after")
    def _records_name_what_they_record(self) -> "TurnsCreate":
        """Refuses a marker or an explanation grading would ignore, and a point on no question's
        board. Checked on saving only: stored rows are read back through `TurnIn` whatever they
        hold."""
        for turn in self.turns:
            if turn.kind == "marker" and (
                turn.speaker != "interviewer" or turn.question_id is None
            ):
                raise ValueError("A marker is the interviewer's and names its question")
            if turn.kind == "explained" and (
                turn.speaker != "interviewer" or turn.question_id is None or turn.attempt_id is None
            ):
                raise ValueError(
                    "An explanation is the interviewer's and names its question and attempt"
                )
            if turn.kind in BOARD_KINDS and (
                turn.speaker != "interviewer" or turn.question_id is None or turn.attempt_id is None
            ):
                raise ValueError(
                    "A hint or point is the interviewer's and names its question and attempt"
                )
        return self


class TurnsCreated(BaseModel):
    count: int


class InterviewMaterial(BaseModel):
    """What the interviewer is told about a session: its track and questions."""

    track: Track
    questions: list[Question]


class ScoringQuestion(Question):
    """A question with the private material used for scoring (never sent to browsers)."""

    reference_answer: str | None
    rubric: list[str]


class ScoringMaterial(BaseModel):
    track: Track
    questions: list[ScoringQuestion]


Score = Annotated[float, Field(ge=0, le=10)]


class SubScores(BaseModel):
    content: Score
    structure: Score
    delivery: Score
    concision: Score


class StarNotes(BaseModel):
    """How a behavioural answer covered Situation, Task, Action and Result."""

    situation: str
    task: str
    action: str
    result: str


class QuestionScore(BaseModel):
    question_id: uuid.UUID | None
    topic: Annotated[str, Field(min_length=1)]
    score: Score
    strengths: str
    improvements: str
    # Added with the turn-based interview; feedback stored before then has none of them.
    scores: SubScores | None = None
    model_answer: str | None = None
    star: StarNotes | None = None
    # False for a question skipped or left unanswered: its score is 0 and counts nowhere.
    answered: bool = True
    # The interviewer explained the answer: only what was said before that is scored.
    help_given: bool = False


class FeedbackDraft(BaseModel):
    """What the scoring model returns, validated before it is stored."""

    overall_score: Score
    summary: Annotated[str, Field(min_length=1)]
    question_scores: list[QuestionScore]
    next_steps: list[str]


# OpenAI's built-in realtime voices; text-to-speech supports them all too, so the
# read-aloud fallback offers the same choice. OpenAI recommends marin and cedar.
Voice = Literal[
    "alloy", "ash", "ballad", "coral", "echo", "sage", "shimmer", "verse", "marin", "cedar"
]
DEFAULT_VOICE: Voice = "marin"
# Which realtime model runs a voice call: the settings name the model for each.
Interviewer = Literal["standard", "mini"]
SpeechIntro = Literal["none", "first", "next", "last"]


class SpeechRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    question_id: uuid.UUID
    voice: Voice = DEFAULT_VOICE
    # What the interviewer says before the question.
    intro: SpeechIntro = "none"


# `unknown`: OpenAI couldn't be asked, or answered something else.
KeyStatus = Literal["valid", "rejected", "unknown"]


class KeyCheck(BaseModel):
    status: KeyStatus


class SavedKey(BaseModel):
    """What the browser learns about a saved key: never the key itself."""

    last_four: str
    saved_at: datetime
    usable: bool  # False if this server can't open it: the student enters it again


class KeyStorage(BaseModel):
    can_save: bool  # whether this server is set up to keep keys
    saved: SavedKey | None


class Hint(BaseModel):
    hint: str


class HintReservation(BaseModel):
    """A hint generation counted against the student's hourly cap (``id``), a refusal
    with the seconds until one frees up (``retry_after``), or neither: another
    request is writing this hint, or just wrote it (``pending``)."""

    id: int | None = None
    pending: bool = False
    retry_after: int | None = None


class VoiceAgentRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    voice: Voice = DEFAULT_VOICE
    interviewer: Interviewer = "standard"


class VoiceCallReservation(BaseModel):
    """A voice call counted against the hourly caps (``call_id``), or a refusal
    with the seconds until a slot frees up (``retry_after``)."""

    call_id: int | None = None
    retry_after: int | None = None
    # Reserved by the function from before #113's migration, which records the
    # call held from the start: it already counts for its hour, with no hold.
    held: bool = False


class VoiceAgentSetup(BaseModel):
    """What the browser needs to run the voice interviewer.

    ``session`` is exactly the Realtime session config this server opens the call
    with (OpenAI's snake_case shape); the browser applies it unchanged so its
    ``session.update`` matches. There is no credential: the browser sends its
    WebRTC offer to ``POST /sessions/{id}/voice-call``, which opens the call.
    """

    session: dict[str, Any]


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
    question_count: int = 0
    # Questions the student answered (a candidate turn tagged with the question).
    answered_count: int = 0


class TopicProgress(BaseModel):
    topic: str
    average_score: float
    attempts: int


class Progress(BaseModel):
    sessions: list[ProgressPoint]
    topics: list[TopicProgress]
