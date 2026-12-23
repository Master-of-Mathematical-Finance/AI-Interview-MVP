from fastapi import APIRouter, HTTPException, Request, status

from app.auth import CurrentUserDep
from app.repository import DuplicateQuestionError, RepositoryDep, SubmissionLimitError
from app.schemas import Submission, SubmissionCreate

router = APIRouter(prefix="/api/v1/submissions", tags=["submissions"])


@router.post("", status_code=status.HTTP_201_CREATED)
async def create_submission(
    body: SubmissionCreate, user: CurrentUserDep, repo: RepositoryDep, request: Request
) -> Submission:
    """Adds a question the caller was asked to the shared bank, at once. The submission's
    id is the question's."""
    per_day = request.app.state.settings.submissions_per_user_day
    try:
        return await repo.create_submission(user_id=user.id, submission=body, per_day=per_day)
    except DuplicateQuestionError as exc:
        raise HTTPException(
            status.HTTP_409_CONFLICT, detail="This question is already in the bank for this firm."
        ) from exc
    except SubmissionLimitError as exc:
        raise HTTPException(
            status.HTTP_429_TOO_MANY_REQUESTS,
            detail=f"You can add {per_day} questions a day. Try again later.",
            headers={"Retry-After": str(exc.retry_after)},
        ) from exc
