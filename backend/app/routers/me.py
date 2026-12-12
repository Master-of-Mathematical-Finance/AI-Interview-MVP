import uuid

from fastapi import APIRouter, HTTPException, status

from app.auth import CurrentUserDep
from app.repository import RepositoryDep
from app.schemas import Profile, Progress, QuestionMark, QuestionMarkUpdate

router = APIRouter(prefix="/api/v1", tags=["me"])


@router.get("/me")
async def read_me(user: CurrentUserDep, repo: RepositoryDep) -> Profile:
    return await repo.get_profile(user_id=user.id, email=user.email)


@router.get("/me/progress")
async def read_progress(user: CurrentUserDep, repo: RepositoryDep) -> Progress:
    return await repo.get_progress(user_id=user.id)


@router.get("/me/marks")
async def list_marks(user: CurrentUserDep, repo: RepositoryDep) -> list[QuestionMark]:
    """The questions the caller has marked solved or saved."""
    return await repo.list_marks(user_id=user.id)


@router.put("/me/marks/{question_id}")
async def set_mark(
    question_id: uuid.UUID, body: QuestionMarkUpdate, user: CurrentUserDep, repo: RepositoryDep
) -> QuestionMark:
    if not await repo.question_exists(question_id):
        raise HTTPException(status.HTTP_404_NOT_FOUND, detail="Question not found")
    return await repo.set_mark(user_id=user.id, question_id=question_id, update=body)
