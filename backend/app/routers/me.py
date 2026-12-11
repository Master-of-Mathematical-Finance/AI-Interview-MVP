from fastapi import APIRouter
from pydantic import BaseModel

from app.auth import CurrentUserDep

router = APIRouter(prefix="/api/v1", tags=["me"])


class MeResponse(BaseModel):
    id: str
    email: str


@router.get("/me")
def read_me(user: CurrentUserDep) -> MeResponse:
    return MeResponse(id=str(user.id), email=user.email)
