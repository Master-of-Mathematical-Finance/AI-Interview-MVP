from fastapi import APIRouter, HTTPException, status

from app.auth import CurrentUserDep
from app.openai_key import KeyCheckClientDep
from app.schemas import KeyCheck

router = APIRouter(prefix="/api/v1/openai-key", tags=["openai-key"])


@router.post("/check")
async def check_key(_user: CurrentUserDep, client: KeyCheckClientDep) -> KeyCheck:
    """Whether OpenAI accepts the key sent in `X-OpenAI-Key`, before an interview
    starts: valid, rejected, or unknown when OpenAI couldn't say."""
    if client is None:
        return KeyCheck(status="rejected")
    if client.settings.openai_api_key is None:
        raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, detail="No OpenAI API key")
    return KeyCheck(status=await client.check())
