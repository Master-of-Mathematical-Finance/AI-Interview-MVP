from fastapi import APIRouter, HTTPException, Request, status

from app.auth import CurrentUserDep
from app.key_encryption import encrypt_key
from app.key_store import KeyStoreDep
from app.openai_key import KeyCheckClientDep, forget_rejected, key_rejected, sent_key
from app.schemas import KeyCheck, KeyStorage, SavedKey

router = APIRouter(prefix="/api/v1/openai-key", tags=["openai-key"])

# Far shorter than any OpenAI key, whose last four characters are kept readable.
SHORTEST_KEY = 20


@router.get("")
async def read_saved_key(request: Request, user: CurrentUserDep, store: KeyStoreDep) -> KeyStorage:
    """Whether the student has saved a key, and its last four characters."""
    stored = await store.get(user_id=user.id)
    saved = SavedKey(last_four=stored.last_four, saved_at=stored.saved_at) if stored else None
    can_save = request.app.state.settings.openai_key_encryption_key is not None
    return KeyStorage(can_save=can_save, saved=saved)


@router.put("")
async def save_key(
    request: Request, user: CurrentUserDep, store: KeyStoreDep, client: KeyCheckClientDep
) -> SavedKey:
    """Saves the key sent in `X-OpenAI-Key`, encrypted, in place of any earlier one.
    One that OpenAI rejects is refused (424), and the earlier one stays."""
    secret = request.app.state.settings.openai_key_encryption_key
    if secret is None:
        raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, detail="Keys can't be saved")
    key = sent_key(request)
    if not key:
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, detail="No OpenAI API key")
    if client is None or len(key) < SHORTEST_KEY or await client.check() == "rejected":
        raise key_rejected()
    stored = await store.save(
        user_id=user.id,
        encrypted_key=encrypt_key(secret.get_secret_value(), key, user.id),
        last_four=key[-4:],
    )
    return SavedKey(last_four=stored.last_four, saved_at=stored.saved_at)


@router.delete("", status_code=status.HTTP_204_NO_CONTENT)
async def delete_key(user: CurrentUserDep, store: KeyStoreDep) -> None:
    """Deletes the student's saved key, if there is one."""
    await store.delete(user_id=user.id)


@router.post("/check")
async def check_key(
    user: CurrentUserDep, store: KeyStoreDep, client: KeyCheckClientDep
) -> KeyCheck:
    """Whether OpenAI accepts the key sent in `X-OpenAI-Key`, or else the saved one,
    before an interview starts: valid, rejected, or unknown when OpenAI couldn't say."""
    if client is None:
        return KeyCheck(status="rejected")
    if client.settings.openai_api_key is None:
        raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, detail="No OpenAI API key")
    answer = await client.check()
    if answer == "rejected" and client.saved is not None:
        await forget_rejected(store, user, client.saved)
    return KeyCheck(status=answer)
