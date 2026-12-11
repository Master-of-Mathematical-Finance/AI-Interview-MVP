import uuid

from fastapi import APIRouter, HTTPException, status

from app.auth import CurrentUser, CurrentUserDep
from app.interviewer import build_instructions
from app.realtime import RealtimeClientDep, RealtimeUnavailableError, RealtimeUpstreamError
from app.repository import Repository, RepositoryDep
from app.schemas import (
    Feedback,
    RealtimeSecret,
    Session,
    SessionCreate,
    TurnIn,
    TurnsCreate,
    TurnsCreated,
)
from app.scoring import ScoringClientDep, ScoringError, ScoringUnavailableError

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
    if body.question_ids and not await repo.questions_in_track(
        track_id=body.track_id, question_ids=body.question_ids
    ):
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="Every question must belong to the chosen track",
        )
    return await repo.create_session(
        user_id=user.id, track_id=body.track_id, mode=body.mode, question_ids=body.question_ids
    )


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


@router.get("/{session_id}/turns")
async def list_turns(
    session_id: uuid.UUID, user: CurrentUserDep, repo: RepositoryDep
) -> list[TurnIn]:
    """The session's transcript, in the order it was spoken."""
    session = await owned_session(repo, user, session_id)
    return await repo.get_transcript(session_id=session.id)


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
    await repo.release()
    instructions = build_instructions(material)
    try:
        secret, expires_at, model = await realtime.create_client_secret(instructions)
    except RealtimeUnavailableError as exc:
        raise HTTPException(
            status.HTTP_503_SERVICE_UNAVAILABLE, detail="Voice interviews are not configured"
        ) from exc
    except RealtimeUpstreamError as exc:
        raise HTTPException(
            status.HTTP_502_BAD_GATEWAY, detail="Could not start the voice interviewer"
        ) from exc

    return RealtimeSecret(
        client_secret=secret,
        expires_at=expires_at,
        model=model,
        instructions=instructions,
        voice=realtime.settings.realtime_voice,
    )


@router.post("/{session_id}/complete")
async def complete_session(
    session_id: uuid.UUID,
    user: CurrentUserDep,
    repo: RepositoryDep,
    scorer: ScoringClientDep,
) -> Feedback:
    """Ends the session and scores it. Safe to call again: a scored session
    returns its feedback; a failed one is re-scored."""
    session = await owned_session(repo, user, session_id)

    if session.status == "scored":
        feedback = await repo.get_feedback(session_id=session.id)
        if feedback is not None:
            return feedback

    transcript = await repo.get_transcript(session_id=session.id)
    if not any(turn.speaker == "candidate" for turn in transcript):
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT, detail="There is no answer to score yet"
        )

    if session.status == "active":
        await repo.set_session_status(session_id=session.id, status="completed")

    material = await repo.get_scoring_material(session_id=session.id)
    await repo.release()
    try:
        draft = await scorer.score(material, transcript)
    except ScoringUnavailableError as exc:
        raise HTTPException(
            status.HTTP_503_SERVICE_UNAVAILABLE, detail="Scoring is not configured"
        ) from exc
    except ScoringError as exc:
        await repo.set_session_status(session_id=session.id, status="failed")
        raise HTTPException(
            status.HTTP_502_BAD_GATEWAY, detail="Scoring failed; try again"
        ) from exc

    return await repo.save_feedback(session_id=session.id, draft=draft, model=scorer.model)


@router.get("/{session_id}/feedback")
async def get_feedback(
    session_id: uuid.UUID, user: CurrentUserDep, repo: RepositoryDep
) -> Feedback:
    session = await owned_session(repo, user, session_id)
    feedback = await repo.get_feedback(session_id=session.id)
    if feedback is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, detail="Feedback is not ready")
    return feedback
