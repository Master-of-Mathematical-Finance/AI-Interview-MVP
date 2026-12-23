"""Data access for tracks, questions, sessions and turns."""

import asyncio
import contextlib
import json
import logging
import uuid
from typing import Annotated, Protocol

from fastapi import Depends
from sqlalchemy import text
from sqlalchemy.exc import DBAPIError, IntegrityError
from sqlalchemy.ext.asyncio import AsyncSession

from app.db import get_db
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
from app.scoring import has_words

logger = logging.getLogger(__name__)


class InterviewNotActiveError(Exception):
    """The interview finished (or was scored) before a voice call or turns could be recorded."""


class DuplicateQuestionError(Exception):
    """The bank already has this question for this firm."""


class SubmissionLimitError(Exception):
    """The student has added as many questions as they can in 24 hours."""

    def __init__(self, retry_after: int) -> None:
        super().__init__(retry_after)
        self.retry_after = retry_after


def same_question(prompt: str) -> str:
    """As `same_text`, but one of several lines may be code, where spacing and capitals matter."""
    return prompt if "\n" in prompt else same_text(prompt)


def same_text(text: str) -> str:
    """What two firms or questions are compared by: capitals and spacing don't count."""
    return " ".join(text.split()).casefold()


# Bank difficulty (1 to 5) for the form's three levels, as in supabase/content.
DIFFICULTY = {"easy": 1, "medium": 3, "hard": 5}

# Postgres' object_not_in_prerequisite_state: the reservation's "not active".
NOT_ACTIVE = "55000"


class VoiceCallTimeoutError(TimeoutError):
    """A voice call's slot couldn't be reserved in time: a lock or the database stalled."""


# How long recording or releasing a voice call may wait on a lock, or run (in
# the database), and how long its commit may take (in the driver): a stalled
# lock or commit can't hold a request, and its connection, for ever.
VOICE_CALL_SECONDS = 5.0
# Postgres' lock_not_available and query_canceled (statement_timeout).
_TIMED_OUT = {"55P03", "57014"}
# Postgres' undefined_function: a database without #113's migration yet.
UNDEFINED_FUNCTION = "42883"
# The reservation functions, newest first. Before #113's migration only
# reserve_voice_call exists, and the calls it records are held from the start
# (they count for their hour, so they need no hold).
_RESERVE_FUNCTIONS = ("reserve_pending_voice_call", "reserve_voice_call")


async def _bounded(db: AsyncSession) -> None:
    """Bounds the rest of this transaction's lock waits and statements, in the database."""
    limit = f"{int(VOICE_CALL_SECONDS * 1000)}ms"
    await db.execute(
        text(
            "select set_config('lock_timeout', :limit, true),"
            " set_config('statement_timeout', :limit, true)"
        ),
        {"limit": limit},
    )


def _app_deadline() -> float:
    """How long the API itself waits for the database's work before a commit
    (a connection, a statement's result): a little past the database's own
    limits, which normally answer first, so a stalled connection can't hold a
    request either."""
    return VOICE_CALL_SECONDS + 1.0


async def _abandon(db: AsyncSession) -> None:
    """Gives up an uncommitted transaction whose connection stalled: rolled back
    if it answers in time, else the connection is dropped (the database rolls
    the transaction back when it goes). Nothing was committed either way."""
    try:
        async with asyncio.timeout(VOICE_CALL_SECONDS):
            await db.rollback()
    except Exception:
        with contextlib.suppress(Exception):
            await db.invalidate()


async def _commit_in_time(db: AsyncSession) -> None:
    """Commits, giving up (TimeoutError: the outcome is unknown) after VOICE_CALL_SECONDS."""
    async with asyncio.timeout(VOICE_CALL_SECONDS):
        await db.commit()


# A hint not written by then never will be: OpenAI is given a minute.
HINT_LAPSES_SECONDS = 70


class Repository(Protocol):
    async def release(self) -> None:
        """End the current transaction so its connection returns to the pool.

        Call before slow external calls (OpenAI), so a request never holds a
        database connection idle in a transaction while it waits.
        """
        ...

    async def list_tracks(self) -> list[Track]: ...

    async def list_questions(
        self,
        *,
        track_slug: str | None,
        topic: str | None,
        difficulty: int | None,
        sources: list[str] | None = None,
    ) -> list[Question]: ...

    async def catalog_summary(self) -> CatalogSummary: ...

    async def get_profile(self, *, user_id: uuid.UUID, email: str) -> Profile: ...

    async def question_exists(self, question_id: uuid.UUID) -> bool: ...

    async def list_marks(self, *, user_id: uuid.UUID) -> list[QuestionMark]: ...

    async def set_mark(
        self, *, user_id: uuid.UUID, question_id: uuid.UUID, update: QuestionMarkUpdate
    ) -> QuestionMark: ...

    async def create_submission(
        self, *, user_id: uuid.UUID, submission: SubmissionCreate, per_day: int
    ) -> Submission:
        """Publishes the question in the shared bank and keeps the submission, together.
        Raises `DuplicateQuestionError` or `SubmissionLimitError`, saving neither."""
        ...

    async def track_exists(self, track_id: uuid.UUID) -> bool: ...

    async def askable_track_question_ids(self, track_id: uuid.UUID) -> list[uuid.UUID]:
        """The track's questions that can be asked in a mock interview (#89)."""
        ...

    async def questions_in_track(
        self, *, track_id: uuid.UUID, question_ids: list[uuid.UUID]
    ) -> bool: ...

    async def create_session(
        self,
        *,
        user_id: uuid.UUID,
        track_id: uuid.UUID,
        mode: SessionMode,
        question_ids: list[uuid.UUID] | None = None,
    ) -> Session: ...

    async def get_session(self, *, user_id: uuid.UUID, session_id: uuid.UUID) -> Session | None: ...

    async def add_turns(
        self,
        *,
        user_id: uuid.UUID,
        session_id: uuid.UUID,
        turns: list[TurnIn],
        batch_id: uuid.UUID | None = None,
    ) -> int: ...

    async def has_batch(self, *, session_id: uuid.UUID, batch_id: uuid.UUID) -> bool:
        """Whether the session has stored this batch of turns."""
        ...

    async def get_interview_material(self, *, session_id: uuid.UUID) -> InterviewMaterial: ...

    async def set_session_status(
        self, *, session_id: uuid.UUID, status: SessionStatus
    ) -> Session: ...

    async def get_scoring_material(self, *, session_id: uuid.UUID) -> ScoringMaterial: ...

    async def get_transcript(self, *, session_id: uuid.UUID) -> list[TurnIn]: ...

    async def save_feedback(
        self, *, session_id: uuid.UUID, draft: FeedbackDraft, model: str
    ) -> Feedback: ...

    async def get_feedback(self, *, session_id: uuid.UUID) -> Feedback | None: ...

    async def get_progress(self, *, user_id: uuid.UUID) -> Progress: ...

    async def reserve_voice_call(
        self,
        *,
        session_id: uuid.UUID,
        user_id: uuid.UUID,
        per_session: int,
        per_user: int,
        attempts_per_user: int,
    ) -> VoiceCallReservation:
        """Counts a call against the interview's and the student's hourly caps, and
        the request it forwards against the student's hourly attempt cap, or refuses
        it. Raises `InterviewNotActiveError` if the interview has finished, checked
        atomically with the reservation."""
        ...

    async def release_voice_call(self, *, call_id: int) -> None:
        """Uncounts a call that surely never started."""
        ...

    async def hold_voice_call(self, *, call_id: int) -> bool:
        """Counts a call that may have started for its whole hour, and says
        whether it does. A reservation is pending until then: unheld, it stops
        counting by itself shortly after it was made (a refused call whose
        release failed), and once it has lapsed it can't be held (its slot may
        have gone to another call)."""
        ...

    async def confirm_voice_call(self, *, session_id: uuid.UUID) -> bool:
        """Whether the interview is still active once its call has opened, read
        under the interview row's lock: a completion that commits after the
        reservation is seen here, and one still in progress is waited for."""
        ...

    async def get_hint(
        self, *, user_id: uuid.UUID, session_id: uuid.UUID, question_id: uuid.UUID
    ) -> str | None:
        """The hint already written for this question of the session, if any."""
        ...

    async def reserve_hint(
        self, *, user_id: uuid.UUID, session_id: uuid.UUID, question_id: uuid.UUID, per_hour: int
    ) -> HintReservation:
        """Counts a hint generation against the student's hourly cap, or refuses it.
        Only one at a time is given out for a question of a session: until it is
        saved, fails or lapses (`HINT_LAPSES_SECONDS`), others find it pending."""
        ...

    async def fail_hint(self, *, user_id: uuid.UUID, hint_id: int) -> None:
        """Ends a reservation whose generation failed. It still counts for its hour."""
        ...

    async def save_hint(self, *, user_id: uuid.UUID, hint_id: int, hint: str) -> bool:
        """Stores a reserved hint. False if another request's was stored first."""
        ...


def in_spoken_order(turns: list[TurnIn]) -> list[TurnIn]:
    """Turns in save order, except that within each attempt the candidate's turns
    that say when they began are put in that order (a speech start reported after
    a later typed answer was saved reads back first, #110). They take the places
    that attempt's timed candidate turns had, so every other turn stays where it
    was saved. Markers never move: which attempt is a question's latest, and which
    attempt a turn naming none belongs to, still follow save order. Blank turns
    have no words to order and stay put too, so an answer never moves past
    another attempt's. Equal times keep save order."""
    slots: dict[tuple[uuid.UUID | None, uuid.UUID], list[int]] = {}
    for i, turn in enumerate(turns):
        if (
            turn.speaker == "candidate"
            and turn.attempt_id is not None
            and turn.began_at is not None
            and has_words(turn.content)
        ):
            slots.setdefault((turn.question_id, turn.attempt_id), []).append(i)
    ordered = list(turns)
    for places in slots.values():
        timed = sorted((turns[i] for i in places), key=lambda turn: turn.began_at or 0)
        for place, turn in zip(places, timed, strict=True):
            ordered[place] = turn
    return ordered


# Questions in a session that chose none: the first ones of its track.
DEFAULT_INTERVIEW_QUESTIONS = 5

SESSION_COLUMNS = """
    id, track_id, mode::text, status::text, started_at, ended_at,
    coalesce(
      (select array_agg(sq.question_id order by sq.position)
       from public.session_questions sq where sq.session_id = interview_sessions.id),
      '{}'
    ) as question_ids
"""
# What students may see of a question: never reference_answer or rubric.
QUESTION_COLUMNS = """
    q.id, q.topic, q.difficulty, q.prompt, q.slug, q.source, q.firm, q.role, q.round,
    q.title, q.hint, q.solution, q.follow_ups
"""
TRACK_COLUMNS = "t.id, t.slug, t.name, t.kind, t.description, t.position"
MARK_COLUMNS = """
    question_id, solved_at is not null as solved, saved_at is not null as saved,
    solved_at, saved_at
"""
FEEDBACK_COLUMNS = (
    "session_id, overall_score::float as overall_score, summary, question_scores, "
    "next_steps, model, created_at"
)


class SqlRepository:
    def __init__(self, db: AsyncSession) -> None:
        self.db = db

    async def release(self) -> None:
        await self.db.commit()

    async def list_tracks(self) -> list[Track]:
        """Tracks that hold questions, in display order."""
        rows = await self.db.execute(text(f"""
                select {TRACK_COLUMNS}, count(tq.question_id)::int as question_count
                from public.tracks t
                join public.track_questions tq on tq.track_id = t.id
                group by t.id
                order by t.position, t.name
                """))
        return [Track.model_validate(row) for row in rows.mappings()]

    async def list_questions(
        self,
        *,
        track_slug: str | None,
        topic: str | None,
        difficulty: int | None,
        sources: list[str] | None = None,
    ) -> list[Question]:
        # Bank order: the position in the Mixed track follows the source files (grouped by
        # firm, role and round). Questions outside the bank come last.
        rows = await self.db.execute(
            text(f"""
                select {QUESTION_COLUMNS}
                from public.questions q
                left join public.track_questions mixed
                  on mixed.question_id = q.id
                  and mixed.track_id = (select id from public.tracks where slug = 'mixed')
                where (cast(:topic as text) is null or q.topic = :topic)
                  and (cast(:difficulty as smallint) is null or q.difficulty = :difficulty)
                  and (cast(:sources as text[]) is null or q.source = any(:sources))
                  and (
                    cast(:track as text) is null
                    or exists (
                      select 1 from public.track_questions tq
                      join public.tracks t on t.id = tq.track_id
                      where tq.question_id = q.id and t.slug = :track
                    )
                  )
                order by mixed.position nulls last, q.topic, q.difficulty, q.created_at, q.id
                """),
            {
                "track": track_slug,
                "topic": topic,
                "difficulty": difficulty,
                "sources": sources or None,
            },
        )
        return [Question.model_validate(row) for row in rows.mappings()]

    async def catalog_summary(self) -> CatalogSummary:
        row = (await self.db.execute(text("""
                        select
                          count(*) filter (where source = 'interview')::int
                            as interview_questions,
                          count(*) filter (where source = 'brainteaser')::int as brain_teasers,
                          coalesce(
                            array_agg(distinct firm)
                              filter (where source = 'interview' and firm is not null),
                            '{}'
                          ) as firms
                        from public.questions
                        """))).mappings().one()
        summary = CatalogSummary.model_validate(row)
        # Alphabetical as people read it, whatever the database collation.
        summary.firms.sort(key=str.casefold)
        return summary

    async def get_profile(self, *, user_id: uuid.UUID, email: str) -> Profile:
        row = (
            await self.db.execute(
                text("select display_name, cohort from public.profiles where id = :id"),
                {"id": user_id},
            )
        ).mappings().one_or_none() or {}
        return Profile(id=user_id, email=email, **dict(row))

    async def question_exists(self, question_id: uuid.UUID) -> bool:
        result = await self.db.execute(
            text("select exists (select 1 from public.questions where id = :id)"),
            {"id": question_id},
        )
        return bool(result.scalar())

    async def list_marks(self, *, user_id: uuid.UUID) -> list[QuestionMark]:
        rows = await self.db.execute(
            text(f"""
                select {MARK_COLUMNS} from public.question_marks
                where user_id = :user_id and (solved_at is not null or saved_at is not null)
                order by updated_at desc
                """),
            {"user_id": user_id},
        )
        return [QuestionMark.model_validate(row) for row in rows.mappings()]

    async def set_mark(
        self, *, user_id: uuid.UUID, question_id: uuid.UUID, update: QuestionMarkUpdate
    ) -> QuestionMark:
        # A field left out (null) keeps its value; true stamps it now (unless already set);
        # false clears it.
        result = await self.db.execute(
            text(f"""
                insert into public.question_marks (user_id, question_id, solved_at, saved_at)
                values (
                  :user_id, :question_id,
                  case when cast(:solved as boolean) then now() end,
                  case when cast(:saved as boolean) then now() end
                )
                on conflict (user_id, question_id) do update set
                  solved_at = case
                    when cast(:solved as boolean) is null then question_marks.solved_at
                    when cast(:solved as boolean) then coalesce(question_marks.solved_at, now())
                  end,
                  saved_at = case
                    when cast(:saved as boolean) is null then question_marks.saved_at
                    when cast(:saved as boolean) then coalesce(question_marks.saved_at, now())
                  end,
                  updated_at = now()
                returning {MARK_COLUMNS}
                """),
            {
                "user_id": user_id,
                "question_id": question_id,
                "solved": update.solved,
                "saved": update.saved,
            },
        )
        mark = QuestionMark.model_validate(result.mappings().one())
        await self.db.commit()
        return mark

    async def create_submission(
        self, *, user_id: uuid.UUID, submission: SubmissionCreate, per_day: int
    ) -> Submission:
        # One at a time, so two at once can't both add a question, or a firm spelled two
        # ways, or take a student's last place for the day.
        await self.db.execute(
            text("select pg_advisory_xact_lock(hashtextextended('question_submissions', 0))")
        )
        firms = await self.db.scalars(
            text("select distinct firm from public.questions where source = 'interview'")
        )
        firm = " ".join(submission.firm.split())
        firm = next((f for f in firms if f and same_text(f) == same_text(firm)), firm)
        asked = await self.db.scalars(
            text("""
                select prompt from public.questions
                where source = 'interview' and firm = :firm
                """),
            {"firm": firm},
        )
        if same_question(submission.prompt) in {same_question(prompt) for prompt in asked}:
            raise DuplicateQuestionError
        # With a limit of n, a place is free when the n-th newest is a day old.
        retry_after = await self.db.scalar(
            text("""
                select greatest(1, ceil(extract(
                  epoch from created_at + interval '1 day' - statement_timestamp())))::int
                from public.question_submissions
                where user_id = :user_id
                  and created_at > statement_timestamp() - interval '1 day'
                order by created_at desc offset :others limit 1
                """),
            {"user_id": user_id, "others": per_day - 1},
        )
        if retry_after is not None:
            raise SubmissionLimitError(retry_after)

        data = submission.model_dump() | {"firm": firm}
        follow_ups = json.dumps(data["follow_ups"])
        result = await self.db.execute(
            text("""
                insert into public.question_submissions
                  (user_id, title, prompt, topic, firm, role, round, difficulty, solution,
                   follow_ups, year_asked, cohort, anonymous, status)
                values
                  (:user_id, :title, :prompt, :topic, :firm, :role, :round, :difficulty,
                   :solution, cast(:follow_ups as jsonb), :year_asked, :cohort, :anonymous,
                   'accepted')
                returning id, status, created_at
                """),
            {**data, "user_id": user_id, "follow_ups": follow_ups},
        )
        created = Submission.model_validate(result.mappings().one())
        # Same id as the submission: that is how a bad question is traced and removed
        # (`delete from public.questions where id = ...`, or `askable = false`). The
        # student's own answer isn't published or used for marking: nobody checked it.
        await self.db.execute(
            text("""
                insert into public.questions
                  (id, source, topic, difficulty, prompt, firm, role, round, title, follow_ups)
                values
                  (:id, 'interview', :topic, :level, :prompt, :firm, :role, :round, :title,
                   cast(:follow_ups as jsonb))
                """),
            {
                "id": created.id,
                "topic": submission.topic,
                "level": DIFFICULTY.get(submission.difficulty or ""),
                "prompt": submission.prompt,
                "firm": firm,
                # The bank has null, never blank, for what isn't known.
                "role": submission.role or None,
                "round": submission.round or None,
                "title": submission.title,
                "follow_ups": follow_ups,
            },
        )
        # Last in its topic's track. In Mixed, whose order the bank lists questions in, at the
        # place of its firm's last question, so a firm's stay together; a new firm goes last.
        await self.db.execute(
            text("""
                insert into public.track_questions (track_id, question_id, position)
                select t.id, :id, coalesce(
                  (select max(tq.position) from public.track_questions tq
                   join public.questions q on q.id = tq.question_id
                   where t.slug = 'mixed' and tq.track_id = t.id
                     and q.source = 'interview' and q.firm = :firm),
                  (select max(tq.position) + 1 from public.track_questions tq
                   where tq.track_id = t.id),
                  1)
                from public.tracks t
                where t.kind = 'topic' and t.slug in ('mixed', :topic)
                """),
            {"id": created.id, "firm": firm, "topic": submission.topic},
        )
        await self.db.commit()
        return created

    async def track_exists(self, track_id: uuid.UUID) -> bool:
        result = await self.db.execute(
            text("select exists (select 1 from public.tracks where id = :id)"), {"id": track_id}
        )
        return bool(result.scalar())

    async def askable_track_question_ids(self, track_id: uuid.UUID) -> list[uuid.UUID]:
        result = await self.db.execute(
            text("""
                select tq.question_id from public.track_questions tq
                join public.questions q on q.id = tq.question_id
                where tq.track_id = :track_id and q.askable
                order by tq.position, tq.question_id
                """),
            {"track_id": track_id},
        )
        return list(result.scalars())

    async def questions_in_track(
        self, *, track_id: uuid.UUID, question_ids: list[uuid.UUID]
    ) -> bool:
        result = await self.db.execute(
            text("""
                select count(*) from public.track_questions
                where track_id = :track_id and question_id = any(:ids)
                """),
            {"track_id": track_id, "ids": question_ids},
        )
        return result.scalar() == len(set(question_ids))

    async def create_session(
        self,
        *,
        user_id: uuid.UUID,
        track_id: uuid.UUID,
        mode: SessionMode,
        question_ids: list[uuid.UUID] | None = None,
    ) -> Session:
        result = await self.db.execute(
            text("""
                insert into public.interview_sessions (user_id, track_id, mode)
                values (:user_id, :track_id, cast(:mode as public.session_mode))
                returning id
                """),
            {"user_id": user_id, "track_id": track_id, "mode": mode},
        )
        session_id = result.scalar_one()
        if question_ids:
            await self.db.execute(
                text("""
                    insert into public.session_questions (session_id, question_id, position)
                    values (:session_id, :question_id, :position)
                    """),
                [
                    {"session_id": session_id, "question_id": qid, "position": i}
                    for i, qid in enumerate(question_ids)
                ],
            )
        session = await self.get_session(user_id=user_id, session_id=session_id)
        await self.db.commit()
        assert session is not None
        return session

    async def get_session(self, *, user_id: uuid.UUID, session_id: uuid.UUID) -> Session | None:
        result = await self.db.execute(
            text(f"""
                select {SESSION_COLUMNS} from public.interview_sessions
                where id = :id and user_id = :user_id
                """),
            {"id": session_id, "user_id": user_id},
        )
        row = result.mappings().one_or_none()
        return Session.model_validate(row) if row else None

    async def has_batch(self, *, session_id: uuid.UUID, batch_id: uuid.UUID) -> bool:
        return bool(
            await self.db.scalar(
                text("""
                    select exists (
                      select 1 from public.session_turn_batches
                      where session_id = :session_id and batch_id = :batch_id)
                    """),
                {"session_id": session_id, "batch_id": batch_id},
            )
        )

    async def add_turns(
        self,
        *,
        user_id: uuid.UUID,
        session_id: uuid.UUID,
        turns: list[TurnIn],
        batch_id: uuid.UUID | None = None,
    ) -> int:
        """Stores turns in the user's own session, in order, and returns how many. A
        named batch is recorded in the same transaction: one the session already
        stored is stored again as nothing (0). A concurrent save of the same batch
        waits on the first, then finds it stored; if the first failed, its batch
        wasn't recorded either. Raises `InterviewNotActiveError` if the interview
        has ended (or isn't the user's)."""
        # Under the interview row's lock: a completion waits for this save, or this
        # sees it ended. A saved answer is never missed by the report.
        status = await self.db.scalar(
            text("""
                select status::text from public.interview_sessions
                where id = :id and user_id = :user_id for share
                """),
            {"id": session_id, "user_id": user_id},
        )
        if status is not None and batch_id is not None:
            recorded = await self.db.execute(
                text("""
                    insert into public.session_turn_batches (session_id, batch_id)
                    values (:session_id, :batch_id)
                    on conflict do nothing
                    returning batch_id
                    """),
                {"session_id": session_id, "batch_id": batch_id},
            )
            if recorded.first() is None:
                await self.db.commit()
                return 0
        if status != "active":
            await self.db.rollback()
            raise InterviewNotActiveError
        await self.db.execute(
            text("""
                insert into public.session_turns
                  (session_id, speaker, content, question_id, attempt_id, kind, began_at)
                values (:session_id, cast(:speaker as public.turn_speaker), :content,
                        :question_id, :attempt_id, :kind, :began_at)
                """),
            [
                {
                    "session_id": session_id,
                    "speaker": turn.speaker,
                    "content": turn.content,
                    "question_id": turn.question_id,
                    "attempt_id": turn.attempt_id,
                    "kind": turn.kind,
                    "began_at": turn.began_at,
                }
                for turn in turns
            ],
        )
        await self.db.commit()
        return len(turns)

    async def _session_track_and_questions(self, session_id: uuid.UUID):
        track_row = (
            (
                await self.db.execute(
                    text("""
                        select t.id, t.slug, t.name, t.kind, t.description, t.position
                        from public.interview_sessions s
                        join public.tracks t on t.id = s.track_id
                        where s.id = :session_id
                        """),
                    {"session_id": session_id},
                )
            )
            .mappings()
            .one()
        )
        # The interviewer and the scorer must see the same questions, in the same order:
        # the session's chosen (or randomly drawn) questions if it has any, otherwise
        # the track's default set. New sessions store their default set when created
        # (#89), so this fallback only serves sessions created before that.
        question_rows = await self.db.execute(
            text(f"""
                with chosen as (
                  select sq.question_id, sq.position
                  from public.session_questions sq where sq.session_id = :session_id
                ),
                default_set as (
                  select tq.question_id, tq.position from public.track_questions tq
                  where tq.track_id = :track_id and not exists (select 1 from chosen)
                  order by tq.position, tq.question_id
                  limit :default_size
                ),
                picked as (
                  select question_id, position from chosen
                  union all
                  select question_id, position from default_set
                )
                select {QUESTION_COLUMNS}, q.reference_answer, q.rubric
                from picked p
                join public.questions q on q.id = p.question_id
                order by p.position, q.id
                """),
            {
                "session_id": session_id,
                "track_id": track_row["id"],
                "default_size": DEFAULT_INTERVIEW_QUESTIONS,
            },
        )
        return Track.model_validate(track_row), list(question_rows.mappings())

    async def get_interview_material(self, *, session_id: uuid.UUID) -> InterviewMaterial:
        track, rows = await self._session_track_and_questions(session_id)
        return InterviewMaterial(track=track, questions=[Question.model_validate(r) for r in rows])

    async def get_scoring_material(self, *, session_id: uuid.UUID) -> ScoringMaterial:
        track, rows = await self._session_track_and_questions(session_id)
        return ScoringMaterial(
            track=track,
            questions=[
                ScoringQuestion.model_validate(
                    {**r, "rubric": [str(item) for item in (r["rubric"] or [])]}
                )
                for r in rows
            ],
        )

    async def set_session_status(self, *, session_id: uuid.UUID, status: SessionStatus) -> Session:
        result = await self.db.execute(
            text(f"""
                update public.interview_sessions
                set status = cast(:status as public.session_status),
                    ended_at = coalesce(
                      ended_at, case when :status <> 'active' then now() end
                    )
                where id = :id
                returning {SESSION_COLUMNS}
                """),
            {"id": session_id, "status": status},
        )
        session = Session.model_validate(result.mappings().one())
        await self.db.commit()
        return session

    async def get_transcript(self, *, session_id: uuid.UUID) -> list[TurnIn]:
        rows = await self.db.execute(
            text("""
                select speaker::text as speaker, content, question_id, attempt_id, kind, began_at
                from public.session_turns where session_id = :id order by id
                """),
            {"id": session_id},
        )
        return in_spoken_order([TurnIn.model_validate(row) for row in rows.mappings()])

    async def save_feedback(
        self, *, session_id: uuid.UUID, draft: FeedbackDraft, model: str
    ) -> Feedback:
        data = draft.model_dump(mode="json")
        result = await self.db.execute(
            text(f"""
                insert into public.feedback
                  (session_id, overall_score, summary, question_scores, next_steps, model)
                values (:session_id, :overall_score, :summary,
                        cast(:question_scores as jsonb), cast(:next_steps as jsonb), :model)
                on conflict (session_id) do update set
                  overall_score = excluded.overall_score,
                  summary = excluded.summary,
                  question_scores = excluded.question_scores,
                  next_steps = excluded.next_steps,
                  model = excluded.model,
                  created_at = now()
                returning {FEEDBACK_COLUMNS}
                """),
            {
                "session_id": session_id,
                "overall_score": data["overall_score"],
                "summary": data["summary"],
                "question_scores": json.dumps(data["question_scores"]),
                "next_steps": json.dumps(data["next_steps"]),
                "model": model,
            },
        )
        feedback = Feedback.model_validate(result.mappings().one())
        await self.db.execute(
            text("""
                update public.interview_sessions
                set status = 'scored', ended_at = coalesce(ended_at, now())
                where id = :id
                """),
            {"id": session_id},
        )
        await self.db.commit()
        return feedback

    async def get_feedback(self, *, session_id: uuid.UUID) -> Feedback | None:
        result = await self.db.execute(
            text(f"select {FEEDBACK_COLUMNS} from public.feedback where session_id = :id"),
            {"id": session_id},
        )
        row = result.mappings().one_or_none()
        return Feedback.model_validate(row) if row else None

    async def get_progress(self, *, user_id: uuid.UUID) -> Progress:
        sessions = await self.db.execute(
            text("""
                select s.id as session_id, t.name as track_name, s.started_at,
                       f.overall_score::float as overall_score,
                       coalesce(
                         (select jsonb_object_agg(topic, avg_score)
                          from (
                            select qs ->> 'topic' as topic,
                                   round(avg((qs ->> 'score')::numeric), 2)::float as avg_score
                            from jsonb_array_elements(f.question_scores) qs
                            where coalesce((qs ->> 'answered')::boolean, true)
                            group by qs ->> 'topic'
                          ) per_topic),
                         '{}'::jsonb
                       ) as topic_scores,
                       coalesce(
                         nullif((select count(*) from public.session_questions sq
                                 where sq.session_id = s.id), 0),
                         (select least(count(*), :default_size) from public.track_questions tq
                          where tq.track_id = s.track_id)
                       )::int as question_count,
                       (select count(distinct st.question_id) from public.session_turns st
                        where st.session_id = s.id and st.speaker = 'candidate'
                          and st.question_id is not null)::int as answered_count
                from public.interview_sessions s
                join public.tracks t on t.id = s.track_id
                join public.feedback f on f.session_id = s.id
                where s.user_id = :user_id and f.overall_score is not null
                  -- An interview with nothing answered has no score to track.
                  and (f.question_scores = '[]'::jsonb or exists (
                    select 1 from jsonb_array_elements(f.question_scores) qs
                    where coalesce((qs ->> 'answered')::boolean, true)))
                order by s.started_at
                """),
            {"user_id": user_id, "default_size": DEFAULT_INTERVIEW_QUESTIONS},
        )
        topics = await self.db.execute(
            text("""
                select qs ->> 'topic' as topic,
                       round(avg((qs ->> 'score')::numeric), 2)::float as average_score,
                       count(*)::int as attempts
                from public.interview_sessions s
                join public.feedback f on f.session_id = s.id
                cross join lateral jsonb_array_elements(f.question_scores) qs
                where s.user_id = :user_id
                  and coalesce((qs ->> 'answered')::boolean, true)
                group by qs ->> 'topic'
                order by topic
                """),
            {"user_id": user_id},
        )
        return Progress(
            sessions=[ProgressPoint.model_validate(r) for r in sessions.mappings()],
            topics=[TopicProgress.model_validate(r) for r in topics.mappings()],
        )

    async def reserve_voice_call(
        self,
        *,
        session_id: uuid.UUID,
        user_id: uuid.UUID,
        per_session: int,
        per_user: int,
        attempts_per_user: int,
    ) -> VoiceCallReservation:
        # Checked and recorded in one statement under a per-student lock, so the
        # caps hold across every API process and survive restarts (#86). The
        # function holds the interview row, so it can't finish meanwhile.
        # The request is counted as an attempt in the same transaction (#91):
        # committed with the call it forwards, so a call OpenAI then refuses
        # gives its slot back but its attempt stays.
        for function in _RESERVE_FUNCTIONS:
            try:
                async with asyncio.timeout(_app_deadline()):
                    await _bounded(self.db)
                    attempt_retry = await self._record_attempt(user_id, attempts_per_user)
                    if attempt_retry is not None:
                        await self.db.rollback()
                        return VoiceCallReservation(retry_after=attempt_retry)
                    row = await self.db.execute(
                        text(f"""
                            select call_id, retry_after
                            from public.{function}(
                              :session_id, :user_id, :per_session, :per_user)
                            """),
                        {
                            "session_id": session_id,
                            "user_id": user_id,
                            "per_session": per_session,
                            "per_user": per_user,
                        },
                    )
                    row = row.one()
                    if row.call_id is None:
                        # Refused by the call caps: nothing is forwarded, so no attempt counts.
                        await self.db.rollback()
                        return VoiceCallReservation(retry_after=row.retry_after)
            except TimeoutError as exc:
                # Stalled before the commit (getting a connection, or the result):
                # nothing was committed, so nothing is recorded.
                await _abandon(self.db)
                raise VoiceCallTimeoutError from exc
            except DBAPIError as exc:
                # Bounded: a rollback that stalls drops its connection (#117).
                await _abandon(self.db)
                state = getattr(exc.orig, "sqlstate", None)
                if state == UNDEFINED_FUNCTION and function != _RESERVE_FUNCTIONS[-1]:
                    # Deployed before #113's migration ran: the older function
                    # records the call held, as it always has.
                    continue
                if state == NOT_ACTIVE:
                    raise InterviewNotActiveError from exc
                if state in _TIMED_OUT:
                    # Nothing was recorded: the statement was cancelled in the database.
                    raise VoiceCallTimeoutError from exc
                raise
            break
        try:
            await _commit_in_time(self.db)
        except Exception as exc:
            # The commit's outcome is unknown (the connection failed as it was
            # acknowledged; cancellation is the route's to handle): the call may be
            # stored, and no OpenAI request was sent for it. Its id was taken in
            # this transaction and a sequence never hands it out again, so
            # deleting it on a fresh connection frees the slot if it was stored
            # and changes nothing if it wasn't.
            if row.call_id is not None:
                await self._forget_call(row.call_id, user_id=user_id)
            if isinstance(exc, TimeoutError):
                # The commit stalled: the database was too slow, as for a lock wait.
                raise VoiceCallTimeoutError from exc
            raise
        return VoiceCallReservation(
            call_id=row.call_id,
            retry_after=row.retry_after,
            held=row.call_id is not None and function != _RESERVE_FUNCTIONS[0],
        )

    async def _record_attempt(self, user_id: uuid.UUID, per_hour: int) -> int | None:
        """Records the request as an attempt in this transaction and returns None,
        or returns the seconds until the student may try again. A database without
        #148's migration yet has no attempt cap: the transaction starts over without
        one (its limits set again)."""
        try:
            result = await self.db.execute(
                text("select public.record_voice_call_attempt(:user_id, :per_hour)"),
                {"user_id": user_id, "per_hour": per_hour},
            )
        except DBAPIError as exc:
            if getattr(exc.orig, "sqlstate", None) != UNDEFINED_FUNCTION:
                raise
            await self.db.rollback()
            logger.warning(
                "record_voice_call_attempt is missing: voice-call attempts are not capped"
            )
            await _bounded(self.db)
            return None
        return result.scalar()

    async def _forget_call(self, call_id: int, *, user_id: uuid.UUID) -> None:
        """Deletes a call on a connection of its own, whatever state this one is in.

        The reservation's transaction may still be open (its commit in flight):
        its insert is invisible to another connection until it ends. It holds
        the student's advisory lock until then, so taking that lock first waits
        for it to commit or abort, and the delete, a statement of its own, sees
        what it left.
        """
        engine = self.db.bind
        try:
            async with AsyncSession(engine) as fresh:
                try:
                    # The lock wait and the delete each have the database's
                    # limit: the API waits for both, and the connection.
                    async with asyncio.timeout(2 * _app_deadline()):
                        await _bounded(fresh)
                        await fresh.execute(
                            text(
                                "select pg_advisory_xact_lock(hashtextextended("
                                "'voice_calls:' || cast(:user_id as uuid)::text, 0))"
                            ),
                            {"user_id": user_id},
                        )
                        await fresh.execute(
                            text("delete from public.voice_calls where id = :call_id"),
                            {"call_id": call_id},
                        )
                except Exception:
                    await _abandon(fresh)
                    raise
                await _commit_in_time(fresh)
        except Exception:  # the original failure is what the caller hears of
            logger.warning("Could not release voice call %s after a failed commit", call_id)

    async def hold_voice_call(self, *, call_id: int) -> bool:
        try:
            async with asyncio.timeout(_app_deadline()):
                await _bounded(self.db)
                held = await self.db.scalar(
                    text("select public.hold_voice_call(:call_id)"), {"call_id": call_id}
                )
            await _commit_in_time(self.db)
            return bool(held)
        except Exception:
            # Ready for another try in a fresh transaction (the caller retries).
            # Any failure, a missing function included: only a reservation the
            # older function made is held without this, and the route knows it
            # from the reservation.
            await _abandon(self.db)
            raise

    async def release_voice_call(self, *, call_id: int) -> None:
        try:
            async with asyncio.timeout(_app_deadline()):
                await _bounded(self.db)
                await self.db.execute(
                    text("delete from public.voice_calls where id = :call_id"),
                    {"call_id": call_id},
                )
            await _commit_in_time(self.db)
        except Exception:
            # Ready for another try in a fresh transaction (the caller retries).
            await _abandon(self.db)
            raise

    async def confirm_voice_call(self, *, session_id: uuid.UUID) -> bool:
        # FOR SHARE conflicts with the lock an UPDATE of the row takes: a
        # completion in progress commits first and its status is read here.
        status = await self.db.scalar(
            text("select status::text from public.interview_sessions where id = :id for share"),
            {"id": session_id},
        )
        await self.db.commit()
        return status == "active"

    async def get_hint(
        self, *, user_id: uuid.UUID, session_id: uuid.UUID, question_id: uuid.UUID
    ) -> str | None:
        return await self.db.scalar(
            text("""
                select hint from public.question_hints
                where user_id = :user_id and session_id = :session_id
                  and question_id = :question_id and hint is not null
                """),
            {"user_id": user_id, "session_id": session_id, "question_id": question_id},
        )

    async def reserve_hint(
        self, *, user_id: uuid.UUID, session_id: uuid.UUID, question_id: uuid.UUID, per_hour: int
    ) -> HintReservation:
        # One at a time per student, so two requests can't both take the last one.
        await self.db.execute(
            text("""
                select pg_advisory_xact_lock(
                  hashtextextended('question_hints:' || cast(:user_id as text), 0))
                """),
            {"user_id": str(user_id)},
        )
        pending = await self.db.scalar(
            text("""
                select exists (
                  select 1 from public.question_hints
                  where user_id = :user_id and session_id = :session_id
                    and question_id = :question_id
                    and not failed
                    and (hint is not null
                      or requested_at > clock_timestamp() - :lapses * interval '1 second'))
                """),
            {
                "user_id": user_id,
                "session_id": session_id,
                "question_id": question_id,
                "lapses": HINT_LAPSES_SECONDS,
            },
        )
        if pending:
            await self.db.commit()
            return HintReservation(pending=True)
        # With a cap of c, one is free when the c-th newest leaves the hour. The lock
        # was taken by an earlier statement, so this one's start is late enough, and
        # unlike the clock it can bound the index scan.
        retry_after = await self.db.scalar(
            text("""
                select greatest(1, ceil(extract(
                  epoch from requested_at + interval '1 hour' - statement_timestamp())))::int
                from public.question_hints
                where user_id = :user_id
                  and requested_at > statement_timestamp() - interval '1 hour'
                order by requested_at desc offset :others limit 1
                """),
            {"user_id": user_id, "others": per_hour - 1},
        )
        hint_id = None
        if retry_after is None:
            hint_id = await self.db.scalar(
                text("""
                    insert into public.question_hints (user_id, session_id, question_id)
                    values (:user_id, :session_id, :question_id) returning id
                    """),
                {"user_id": user_id, "session_id": session_id, "question_id": question_id},
            )
        await self.db.commit()
        return HintReservation(id=hint_id, retry_after=retry_after)

    async def fail_hint(self, *, user_id: uuid.UUID, hint_id: int) -> None:
        await self.db.execute(
            text("""
                update public.question_hints set failed = true
                where id = :id and user_id = :user_id and hint is null
                """),
            {"id": hint_id, "user_id": user_id},
        )
        await self.db.commit()

    async def save_hint(self, *, user_id: uuid.UUID, hint_id: int, hint: str) -> bool:
        try:
            await self.db.execute(
                text("""
                    update public.question_hints set hint = :hint
                    where id = :id and user_id = :user_id
                    """),
                {"id": hint_id, "user_id": user_id, "hint": hint},
            )
            await self.db.commit()
        except IntegrityError:
            # The one written hint per question is there already (a unique index).
            await self.db.rollback()
            return False
        return True


def get_repository(db: Annotated[AsyncSession, Depends(get_db)]) -> Repository:
    return SqlRepository(db)


RepositoryDep = Annotated[Repository, Depends(get_repository)]
