"""Data access for tracks, questions, sessions and turns."""

import uuid
from typing import Annotated, Protocol

from fastapi import Depends
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.db import get_db
from app.schemas import InterviewMaterial, Question, Session, SessionMode, Track, TurnIn


class Repository(Protocol):
    async def list_tracks(self) -> list[Track]: ...

    async def list_questions(
        self, *, track_slug: str | None, topic: str | None, difficulty: int | None
    ) -> list[Question]: ...

    async def track_exists(self, track_id: uuid.UUID) -> bool: ...

    async def create_session(
        self, *, user_id: uuid.UUID, track_id: uuid.UUID, mode: SessionMode
    ) -> Session: ...

    async def get_session(self, *, user_id: uuid.UUID, session_id: uuid.UUID) -> Session | None: ...

    async def add_turns(self, *, session_id: uuid.UUID, turns: list[TurnIn]) -> int: ...

    async def get_interview_material(self, *, session_id: uuid.UUID) -> InterviewMaterial: ...


SESSION_COLUMNS = "id, track_id, mode::text, status::text, started_at, ended_at"


class SqlRepository:
    def __init__(self, db: AsyncSession) -> None:
        self.db = db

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

    async def create_session(
        self, *, user_id: uuid.UUID, track_id: uuid.UUID, mode: SessionMode
    ) -> Session:
        result = await self.db.execute(
            text(
                f"""
                insert into public.interview_sessions (user_id, track_id, mode)
                values (:user_id, :track_id, cast(:mode as public.session_mode))
                returning {SESSION_COLUMNS}
                """
            ),
            {"user_id": user_id, "track_id": track_id, "mode": mode},
        )
        session = Session.model_validate(result.mappings().one())
        await self.db.commit()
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

    async def get_interview_material(self, *, session_id: uuid.UUID) -> InterviewMaterial:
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
        question_rows = await self.db.execute(
            text(
                """
                select q.id, q.topic, q.difficulty, q.prompt
                from public.track_questions tq
                join public.questions q on q.id = tq.question_id
                where tq.track_id = :track_id
                order by tq.position, q.id
                limit :limit
                """
            ),
            {"track_id": track_row["id"], "limit": MAX_INTERVIEW_QUESTIONS},
        )
        return InterviewMaterial(
            track=Track.model_validate(track_row),
            questions=[Question.model_validate(row) for row in question_rows.mappings()],
        )


MAX_INTERVIEW_QUESTIONS = 5


def get_repository(db: Annotated[AsyncSession, Depends(get_db)]) -> Repository:
    return SqlRepository(db)


RepositoryDep = Annotated[Repository, Depends(get_repository)]
