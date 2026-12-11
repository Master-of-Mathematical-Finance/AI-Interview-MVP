import uuid

from fastapi import APIRouter, HTTPException, status

from app.auth import CurrentUser, CurrentUserDep
from app.interviewer import build_instructions
from app.realtime import RealtimeClientDep, RealtimeUnavailableError, RealtimeUpstreamError
from app.repository import Repository, RepositoryDep
from app.schemas import RealtimeSecret, Session, SessionCreate, TurnsCreate, TurnsCreated

router = APIRouter(prefix="/api/v1/sessions", tags=["sessions"])


async def owned_session(repo: Repository, user: CurrentUser, session_id: uuid.UUID) -> Session:
    session = await repo.get_session(user_id=user.id, session_id=session_id)
    if session is None:
        # 404 (not 403) so other users' session ids are not revealed.
        raise HTTPException(status.HTTP_404_NOT_FOUND, detail="Session not found")
    return session


@router.post("", status_code=status.HTTP_201_CREATED)
async def create_session(body: SessionCreate, user: CurrentUserDep, repo: RepositoryDep) -> Session:
    if not await repo.track_exists(body.track_id):
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, detail="Unknown track")
    return await repo.create_session(user_id=user.id, track_id=body.track_id, mode=body.mode)


@router.get("/{session_id}")
async def get_session(session_id: uuid.UUID, user: CurrentUserDep, repo: RepositoryDep) -> Session:
    return await owned_session(repo, user, session_id)


@router.post("/{session_id}/turns", status_code=status.HTTP_201_CREATED)
async def add_turns(
    session_id: uuid.UUID, body: TurnsCreate, user: CurrentUserDep, repo: RepositoryDep
) -> TurnsCreated:
    session = await owned_session(repo, user, session_id)
    if session.status != "active":
        raise HTTPException(status.HTTP_409_CONFLICT, detail="Session is no longer active")
    count = await repo.add_turns(session_id=session.id, turns=body.turns)
    return TurnsCreated(count=count)


@router.post("/{session_id}/realtime-secret", status_code=status.HTTP_201_CREATED)
async def create_realtime_secret(
    session_id: uuid.UUID,
    user: CurrentUserDep,
    repo: RepositoryDep,
    realtime: RealtimeClientDep,
) -> RealtimeSecret:
    session = await owned_session(repo, user, session_id)
    if session.status != "active":
        raise HTTPException(status.HTTP_409_CONFLICT, detail="Session is no longer active")

    material = await repo.get_interview_material(session_id=session.id)
    try:
        secret, expires_at, model = await realtime.create_client_secret(
            build_instructions(material)
        )
    except RealtimeUnavailableError as exc:
        raise HTTPException(
            status.HTTP_503_SERVICE_UNAVAILABLE, detail="Voice interviews are not configured"
        ) from exc
    except RealtimeUpstreamError as exc:
        raise HTTPException(
            status.HTTP_502_BAD_GATEWAY, detail="Could not start the voice interviewer"
        ) from exc

    return RealtimeSecret(client_secret=secret, expires_at=expires_at, model=model)
