from fastapi import APIRouter, status

from app.auth import CurrentUserDep
from app.repository import RepositoryDep
from app.schemas import Submission, SubmissionCreate

router = APIRouter(prefix="/api/v1/submissions", tags=["submissions"])


@router.post("", status_code=status.HTTP_201_CREATED)
async def create_submission(
    body: SubmissionCreate, user: CurrentUserDep, repo: RepositoryDep
) -> Submission:
    """A question the caller was asked, queued for review before it joins the bank."""
    return await repo.create_submission(user_id=user.id, submission=body)
