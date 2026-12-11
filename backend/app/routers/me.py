from fastapi import APIRouter
from pydantic import BaseModel

from app.auth import CurrentUserDep
from app.repository import RepositoryDep
from app.schemas import Progress

router = APIRouter(prefix="/api/v1", tags=["me"])


class MeResponse(BaseModel):
    id: str
    email: str


@router.get("/me")
def read_me(user: CurrentUserDep) -> MeResponse:
    return MeResponse(id=str(user.id), email=user.email)


@router.get("/me/progress")
async def read_progress(user: CurrentUserDep, repo: RepositoryDep) -> Progress:
    return await repo.get_progress(user_id=user.id)
