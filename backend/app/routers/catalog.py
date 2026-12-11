from typing import Annotated

from fastapi import APIRouter, Query

from app.auth import CurrentUserDep
from app.repository import RepositoryDep
from app.schemas import Question, Track

router = APIRouter(prefix="/api/v1", tags=["catalog"])


@router.get("/tracks")
async def list_tracks(_user: CurrentUserDep, repo: RepositoryDep) -> list[Track]:
    return await repo.list_tracks()


@router.get("/questions")
async def list_questions(
    _user: CurrentUserDep,
    repo: RepositoryDep,
    track: Annotated[str | None, Query(max_length=100, description="Track slug")] = None,
    topic: Annotated[str | None, Query(max_length=100)] = None,
    difficulty: Annotated[int | None, Query(ge=1, le=5)] = None,
) -> list[Question]:
    return await repo.list_questions(track_slug=track, topic=topic, difficulty=difficulty)
