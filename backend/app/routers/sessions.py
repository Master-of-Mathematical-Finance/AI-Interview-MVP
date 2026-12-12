import random
import uuid

from fastapi import APIRouter, HTTPException, Response, status

from app.auth import CurrentUser, CurrentUserDep
from app.repository import Repository, RepositoryDep
from app.schemas import (
    Feedback,
    Session,
    SessionCreate,
    SpeechRequest,
    TurnIn,
    TurnsCreate,
    TurnsCreated,
    VoiceAgentGrant,
    VoiceAgentRequest,
)
from app.scoring import ScoringClientDep, ScoringError, ScoringUnavailableError
from app.speech import SpeechClientDep, SpeechError, SpeechUnavailableError, spoken_text
from app.voice_agent import (
    GrantLimiterDep,
    TooManyGrantsError,
    VoiceAgentClientDep,
    VoiceAgentError,
    VoiceAgentUnavailableError,
    realtime_session,
)

router = APIRouter(prefix="/api/v1/sessions", tags=["sessions"])


async def owned_session(repo: Repository, user: CurrentUser, session_id: uuid.UUID) -> Session:
    session = await repo.get_session(user_id=user.id, session_id=session_id)
    if session is None:
        # 404 (not 403) so other users' session ids are not revealed.
        raise HTTPException(status.HTTP_404_NOT_FOUND, detail="Session not found")
    return session


async def with_questions(repo: Repository, session: Session) -> Session:
    """The session with the questions the interviewer will ask, in order."""
    material = await repo.get_interview_material(session_id=session.id)
    return session.model_copy(update={"questions": material.questions})


@router.post("", status_code=status.HTTP_201_CREATED)
async def create_session(body: SessionCreate, user: CurrentUserDep, repo: RepositoryDep) -> Session:
    if not await repo.track_exists(body.track_id):
        raise HTTPException(status.HTTP_422_UNPROCESSABLE_CONTENT, detail="Unknown track")
    question_ids = body.question_ids
    if question_ids and not await repo.questions_in_track(
        track_id=body.track_id, question_ids=question_ids
    ):
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT,
            detail="Every question must belong to the chosen track",
        )
    if body.question_count is not None:
        # A fresh random set each time; a track smaller than the count gives all of it.
        pool = await repo.track_question_ids(body.track_id)
        question_ids = random.sample(pool, min(body.question_count, len(pool)))
    session = await repo.create_session(
        user_id=user.id, track_id=body.track_id, mode=body.mode, question_ids=question_ids
    )
    return await with_questions(repo, session)


@router.get("/{session_id}")
async def get_session(session_id: uuid.UUID, user: CurrentUserDep, repo: RepositoryDep) -> Session:
    return await with_questions(repo, await owned_session(repo, user, session_id))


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


@router.post(
    "/{session_id}/speech",
    response_class=Response,
    responses={200: {"content": {"audio/mpeg": {}}, "description": "The question, spoken"}},
)
async def speak_question(
    session_id: uuid.UUID,
    body: SpeechRequest,
    user: CurrentUserDep,
    repo: RepositoryDep,
    speech: SpeechClientDep,
) -> Response:
    """Reads one of the session's questions aloud, in the student's chosen voice."""
    session = await owned_session(repo, user, session_id)
    material = await repo.get_interview_material(session_id=session.id)
    await repo.release()
    question = next((q for q in material.questions if q.id == body.question_id), None)
    if question is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, detail="Question not in this session")
    try:
        audio = await speech.speak(spoken_text(question, body.intro), body.voice)
    except SpeechUnavailableError as exc:
        raise HTTPException(
            status.HTTP_503_SERVICE_UNAVAILABLE, detail="Spoken questions are not configured"
        ) from exc
    except SpeechError as exc:
        raise HTTPException(
            status.HTTP_502_BAD_GATEWAY, detail="Could not read the question aloud"
        ) from exc
    return Response(
        content=audio, media_type="audio/mpeg", headers={"Cache-Control": "private, max-age=3600"}
    )


@router.post("/{session_id}/voice-agent")
async def start_voice_agent(
    session_id: uuid.UUID,
    body: VoiceAgentRequest,
    user: CurrentUserDep,
    repo: RepositoryDep,
    agent: VoiceAgentClientDep,
    limiter: GrantLimiterDep,
) -> VoiceAgentGrant:
    """A short-lived client secret for the live voice interviewer, and the exact
    session config it was minted with. The OpenAI key never leaves the server."""
    session = await owned_session(repo, user, session_id)
    if session.status != "active":
        raise HTTPException(status.HTTP_409_CONFLICT, detail="Session is no longer active")
    material = await repo.get_interview_material(session_id=session.id)
    await repo.release()
    if not material.questions:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT, detail="This interview has no questions"
        )
    config = realtime_session(agent.settings, material, body.voice)
    try:
        stamp = limiter.take(user.id, session.id)
    except TooManyGrantsError as exc:
        raise HTTPException(
            status.HTTP_429_TOO_MANY_REQUESTS,
            detail="Too many voice calls started. Try again later.",
            headers={"Retry-After": str(exc.retry_after)},
        ) from exc
    try:
        secret, expires_at = await agent.mint(config)
    except VoiceAgentUnavailableError as exc:
        limiter.give_back(user.id, session.id, stamp)
        raise HTTPException(
            status.HTTP_503_SERVICE_UNAVAILABLE, detail="The voice interviewer is not configured"
        ) from exc
    except VoiceAgentError as exc:
        limiter.give_back(user.id, session.id, stamp)
        raise HTTPException(
            status.HTTP_502_BAD_GATEWAY, detail="Could not start the voice interviewer"
        ) from exc
    return VoiceAgentGrant(client_secret=secret, expires_at=expires_at, session=config)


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
