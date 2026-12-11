"""Data access for tracks, questions, sessions and turns."""

import json
import uuid
from typing import Annotated, Protocol

from fastapi import Depends
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.db import get_db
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


class Repository(Protocol):
    async def release(self) -> None:
        """End the current transaction so its connection returns to the pool.

        Call before slow external calls (OpenAI), so a request never holds a
        database connection idle in a transaction while it waits.
        """
        ...

    async def list_tracks(self) -> list[Track]: ...

    async def list_questions(
        self, *, track_slug: str | None, topic: str | None, difficulty: int | None
    ) -> list[Question]: ...

    async def track_exists(self, track_id: uuid.UUID) -> bool: ...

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

    async def add_turns(self, *, session_id: uuid.UUID, turns: list[TurnIn]) -> int: ...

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


SESSION_COLUMNS = """
    id, track_id, mode::text, status::text, started_at, ended_at,
    coalesce(
      (select array_agg(sq.question_id order by sq.position)
       from public.session_questions sq where sq.session_id = interview_sessions.id),
      '{}'
    ) as question_ids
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
        rows = await self.db.execute(
            text("select id, slug, name, kind, description from public.tracks order by name")
        )
        return [Track.model_validate(row) for row in rows.mappings()]

    async def list_questions(
        self, *, track_slug: str | None, topic: str | None, difficulty: int | None
    ) -> list[Question]:
        rows = await self.db.execute(
            text(
                """
                select q.id, q.topic, q.difficulty, q.prompt
                from public.questions q
                where (cast(:topic as text) is null or q.topic = :topic)
                  and (cast(:difficulty as smallint) is null or q.difficulty = :difficulty)
                  and (
                    cast(:track as text) is null
                    or exists (
                      select 1 from public.track_questions tq
                      join public.tracks t on t.id = tq.track_id
                      where tq.question_id = q.id and t.slug = :track
                    )
                  )
                order by q.topic, q.difficulty, q.created_at, q.id
                """
            ),
            {"track": track_slug, "topic": topic, "difficulty": difficulty},
        )
        return [Question.model_validate(row) for row in rows.mappings()]

    async def track_exists(self, track_id: uuid.UUID) -> bool:
        result = await self.db.execute(
            text("select exists (select 1 from public.tracks where id = :id)"), {"id": track_id}
        )
        return bool(result.scalar())

    async def questions_in_track(
        self, *, track_id: uuid.UUID, question_ids: list[uuid.UUID]
    ) -> bool:
        result = await self.db.execute(
            text(
                """
                select count(*) from public.track_questions
                where track_id = :track_id and question_id = any(:ids)
                """
            ),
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
            text(
                """
                insert into public.interview_sessions (user_id, track_id, mode)
                values (:user_id, :track_id, cast(:mode as public.session_mode))
                returning id
                """
            ),
            {"user_id": user_id, "track_id": track_id, "mode": mode},
        )
        session_id = result.scalar_one()
        if question_ids:
            await self.db.execute(
                text(
                    """
                    insert into public.session_questions (session_id, question_id, position)
                    values (:session_id, :question_id, :position)
                    """
                ),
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
            text(
                f"""
                select {SESSION_COLUMNS} from public.interview_sessions
                where id = :id and user_id = :user_id
                """
            ),
            {"id": session_id, "user_id": user_id},
        )
        row = result.mappings().one_or_none()
        return Session.model_validate(row) if row else None

    async def add_turns(self, *, session_id: uuid.UUID, turns: list[TurnIn]) -> int:
        await self.db.execute(
            text(
                """
                insert into public.session_turns (session_id, speaker, content, question_id)
                values (:session_id, cast(:speaker as public.turn_speaker), :content, :question_id)
                """
            ),
            [
                {
                    "session_id": session_id,
                    "speaker": turn.speaker,
                    "content": turn.content,
                    "question_id": turn.question_id,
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
                    text(
                        """
                        select t.id, t.slug, t.name, t.kind, t.description
                        from public.interview_sessions s
                        join public.tracks t on t.id = s.track_id
                        where s.id = :session_id
                        """
                    ),
                    {"session_id": session_id},
                )
            )
            .mappings()
            .one()
        )
        # The interviewer and the scorer must see the same questions, in the same order:
        # the drill's chosen questions if it has any, otherwise the track's default set.
        question_rows = await self.db.execute(
            text(
                """
                with chosen as (
                  select sq.question_id, sq.position
                  from public.session_questions sq where sq.session_id = :session_id
                ),
                picked as (
                  select question_id, position from chosen
                  union all
                  select tq.question_id, tq.position from public.track_questions tq
                  where tq.track_id = :track_id and not exists (select 1 from chosen)
                )
                select q.id, q.topic, q.difficulty, q.prompt, q.reference_answer, q.rubric
                from picked p
                join public.questions q on q.id = p.question_id
                order by p.position, q.id
                limit :limit
                """
            ),
            {
                "session_id": session_id,
                "track_id": track_row["id"],
                "limit": MAX_INTERVIEW_QUESTIONS,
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
            text(
                f"""
                update public.interview_sessions
                set status = cast(:status as public.session_status),
                    ended_at = coalesce(
                      ended_at, case when :status <> 'active' then now() end
                    )
                where id = :id
                returning {SESSION_COLUMNS}
                """
            ),
            {"id": session_id, "status": status},
        )
        session = Session.model_validate(result.mappings().one())
        await self.db.commit()
        return session

    async def get_transcript(self, *, session_id: uuid.UUID) -> list[TurnIn]:
        rows = await self.db.execute(
            text(
                """
                select speaker::text as speaker, content, question_id
                from public.session_turns where session_id = :id order by id
                """
            ),
            {"id": session_id},
        )
        return [TurnIn.model_validate(row) for row in rows.mappings()]

    async def save_feedback(
        self, *, session_id: uuid.UUID, draft: FeedbackDraft, model: str
    ) -> Feedback:
        data = draft.model_dump(mode="json")
        result = await self.db.execute(
            text(
                f"""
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
                """
            ),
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
            text(
                """
                update public.interview_sessions
                set status = 'scored', ended_at = coalesce(ended_at, now())
                where id = :id
                """
            ),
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
            text(
                """
                select s.id as session_id, t.name as track_name, s.started_at,
                       f.overall_score::float as overall_score,
                       coalesce(
                         (select jsonb_object_agg(topic, avg_score)
                          from (
                            select qs ->> 'topic' as topic,
                                   round(avg((qs ->> 'score')::numeric), 2)::float as avg_score
                            from jsonb_array_elements(f.question_scores) qs
                            group by qs ->> 'topic'
                          ) per_topic),
                         '{}'::jsonb
                       ) as topic_scores
                from public.interview_sessions s
                join public.tracks t on t.id = s.track_id
                join public.feedback f on f.session_id = s.id
                where s.user_id = :user_id and f.overall_score is not null
                order by s.started_at
                """
            ),
            {"user_id": user_id},
        )
        topics = await self.db.execute(
            text(
                """
                select qs ->> 'topic' as topic,
                       round(avg((qs ->> 'score')::numeric), 2)::float as average_score,
                       count(*)::int as attempts
                from public.interview_sessions s
                join public.feedback f on f.session_id = s.id
                cross join lateral jsonb_array_elements(f.question_scores) qs
                where s.user_id = :user_id
                group by qs ->> 'topic'
                order by topic
                """
            ),
            {"user_id": user_id},
        )
        return Progress(
            sessions=[ProgressPoint.model_validate(r) for r in sessions.mappings()],
            topics=[TopicProgress.model_validate(r) for r in topics.mappings()],
        )


MAX_INTERVIEW_QUESTIONS = 5


def get_repository(db: Annotated[AsyncSession, Depends(get_db)]) -> Repository:
    return SqlRepository(db)


RepositoryDep = Annotated[Repository, Depends(get_repository)]
