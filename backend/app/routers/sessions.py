import asyncio
import contextlib
import logging
import random
import re
import time
import uuid
from collections.abc import Coroutine
from typing import Any

from fastapi import APIRouter, HTTPException, Request, Response, status
from starlette.requests import ClientDisconnect

from app.auth import CurrentUser, CurrentUserDep
from app.hints import HINT_SECONDS, HintClientDep, HintError, HintUnavailableError
from app.openai_key import KeyRejectedError, key_rejected
from app.repository import (
    DEFAULT_INTERVIEW_QUESTIONS,
    InterviewNotActiveError,
    Repository,
    RepositoryDep,
    VoiceCallTimeoutError,
)
from app.schemas import (
    DEFAULT_VOICE,
    Feedback,
    Hint,
    Interviewer,
    Session,
    SessionCreate,
    SpeechRequest,
    TurnIn,
    TurnsCreate,
    TurnsCreated,
    Voice,
    VoiceAgentRequest,
    VoiceAgentSetup,
)
from app.scoring import (
    NOTHING_SCORED,
    ScoringClientDep,
    ScoringError,
    ScoringUnavailableError,
    answered_nothing,
    unanswered_report,
)
from app.speech import SpeechClientDep, SpeechError, SpeechUnavailableError, spoken_text
from app.voice_agent import (
    MAX_OFFER_BYTES,
    InvalidOfferError,
    StartedCall,
    VoiceAgentClient,
    VoiceAgentClientDep,
    VoiceAgentError,
    VoiceAgentUnavailableError,
    check_offer,
    realtime_session,
    session_update_bytes,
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
        # A fresh random set each time, of askable questions only; a track smaller
        # than the count gives all of it.
        pool = await repo.askable_track_question_ids(body.track_id)
        question_ids = random.sample(pool, min(body.question_count, len(pool)))
    elif not question_ids:
        # The track's default set, stored now: the interviewer and the scorer read
        # this set even if the bank changes before the interview is scored.
        pool = await repo.askable_track_question_ids(body.track_id)
        question_ids = pool[:DEFAULT_INTERVIEW_QUESTIONS]
    if not question_ids:
        # Nothing stored would read as a session from before sets were stored,
        # whose unfiltered default set may hold note rows: refused instead.
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT, detail="This track has no questions to ask yet"
        )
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
        # A retry of a batch stored before the interview finished already landed.
        if body.batch_id is not None and await repo.has_batch(
            session_id=session.id, batch_id=body.batch_id
        ):
            return TurnsCreated(count=0)
        raise HTTPException(status.HTTP_409_CONFLICT, detail=NOT_ACTIVE)
    try:
        count = await repo.add_turns(
            user_id=user.id, session_id=session.id, turns=body.turns, batch_id=body.batch_id
        )
    except InterviewNotActiveError as exc:
        # It ended after the session was read.
        raise HTTPException(status.HTTP_409_CONFLICT, detail=NOT_ACTIVE) from exc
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


HINT_POLL_SECONDS = 0.5
HINT_WRITE_SECONDS = 20  # the least worth starting to write one with


@router.post("/{session_id}/questions/{question_id}/hint")
async def give_hint(
    session_id: uuid.UUID,
    question_id: uuid.UUID,
    user: CurrentUserDep,
    repo: RepositoryDep,
    hints: HintClientDep,
) -> Hint:
    """A hint for one of the session's questions: the bank's, or one written by
    OpenAI and kept, so asking again gives the same one."""
    session = await owned_session(repo, user, session_id)
    material = await repo.get_interview_material(session_id=session.id)
    question = next((q for q in material.questions if q.id == question_id), None)
    if question is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, detail="Question not in this session")
    if question.hint and question.hint.strip():
        return Hint(hint=question.hint)
    place = {"user_id": user.id, "session_id": session.id, "question_id": question.id}
    deadline = time.monotonic() + HINT_SECONDS
    while True:
        written = await repo.get_hint(**place)
        if written is not None:
            return Hint(hint=written)
        try:
            hints.require_key()
        except HintUnavailableError as exc:
            raise HTTPException(
                status.HTTP_503_SERVICE_UNAVAILABLE, detail="Hints are not configured"
            ) from exc
        left = deadline - time.monotonic()
        if left <= 0:
            raise HTTPException(status.HTTP_502_BAD_GATEWAY, detail="Could not write a hint")
        if left > HINT_WRITE_SECONDS:
            # Counted (and committed) before OpenAI is called, so a failed call counts too.
            reservation = await repo.reserve_hint(
                **place, per_hour=hints.settings.hints_per_user_hour
            )
            if not reservation.pending:
                break
        # Asked for twice at once (a double click): wait for the first one's hint. If it
        # fails or lapses, this request writes it, unless too little time is left.
        await repo.release()
        await asyncio.sleep(HINT_POLL_SECONDS)
    if reservation.id is None:
        raise HTTPException(
            status.HTTP_429_TOO_MANY_REQUESTS,
            detail="Too many hints asked for. Try again later.",
            headers={"Retry-After": str(reservation.retry_after or 60)},
        )
    try:
        hint = await hints.write(question, seconds=deadline - time.monotonic())
    except Exception as exc:
        await repo.fail_hint(user_id=user.id, hint_id=reservation.id)
        if not isinstance(exc, HintError):
            raise
        raise HTTPException(status.HTTP_502_BAD_GATEWAY, detail="Could not write a hint") from exc
    if not await repo.save_hint(user_id=user.id, hint_id=reservation.id, hint=hint):
        # Another request wrote it after this one lapsed: both get the one stored first.
        hint = await repo.get_hint(**place) or hint
    return Hint(hint=hint)


NOT_ACTIVE = "Session is no longer active"


async def voice_material(repo: Repository, user: CurrentUser, session_id: uuid.UUID):
    """The student's own active session, its questions and what has been said so far,
    for the voice interviewer."""
    session = await owned_session(repo, user, session_id)
    if session.status != "active":
        raise HTTPException(status.HTTP_409_CONFLICT, detail=NOT_ACTIVE)
    material = await repo.get_interview_material(session_id=session.id)
    earlier = await repo.get_transcript(session_id=session.id)
    await repo.release()
    if not material.questions:
        raise HTTPException(
            status.HTTP_422_UNPROCESSABLE_CONTENT, detail="This interview has no questions"
        )
    return session, material, earlier


NOT_CONFIGURED = "The voice interviewer is not configured"

# How long a client has to send its whole offer (a few KiB): one that trickles
# or stalls can't hold the request open, reserving nothing, for ever.
UPLOAD_SECONDS = 10.0
# How long the interview's row may take to read once OpenAI has opened the call:
# a lock held that long can't keep an open call waiting, unanswered.
CONFIRM_SECONDS = 5.0


async def read_capped(request: Request, limit: int) -> bytes:
    """The request body, refusing (413) as soon as it passes `limit` bytes, whether
    or not a Content-Length was sent (a chunked upload is never buffered whole),
    and (408) if it hasn't all arrived within `UPLOAD_SECONDS`."""
    declared = (request.headers.get("content-length") or "").strip()
    if re.fullmatch(r"[0-9]+", declared):
        # Compared as text, never converted: equal-length digit strings order as numbers.
        digits, cap = declared.lstrip("0") or "0", str(limit)
        if len(digits) > len(cap) or (len(digits) == len(cap) and digits > cap):
            raise HTTPException(status.HTTP_413_CONTENT_TOO_LARGE, detail="Offer too large")
    body = bytearray()
    try:
        async with asyncio.timeout(UPLOAD_SECONDS):
            async for chunk in request.stream():
                # Checked before copying: an oversized chunk is never added to the body.
                if len(body) + len(chunk) > limit:
                    raise HTTPException(status.HTTP_413_CONTENT_TOO_LARGE, detail="Offer too large")
                body += chunk
    except TimeoutError as exc:
        raise HTTPException(
            status.HTTP_408_REQUEST_TIMEOUT, detail="The offer took too long to arrive"
        ) from exc
    except ClientDisconnect as exc:
        # The browser left mid-upload: nothing to answer (499, "client closed request").
        raise HTTPException(499, detail="Client closed request") from exc
    return bytes(body)


@router.post("/{session_id}/voice-agent")
async def voice_agent_setup(
    session_id: uuid.UUID,
    body: VoiceAgentRequest,
    user: CurrentUserDep,
    repo: RepositoryDep,
    agent: VoiceAgentClientDep,
) -> VoiceAgentSetup:
    """The Realtime session config for the live voice interviewer, which the
    browser applies once connected. No call starts here, and no credential is
    returned: the call starts at ``POST /voice-call``."""
    _, material, earlier = await voice_material(repo, user, session_id)
    try:
        agent.require_key()
    except VoiceAgentUnavailableError as exc:
        raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, detail=NOT_CONFIGURED) from exc
    return VoiceAgentSetup(
        session=realtime_session(agent.settings, material, body.voice, earlier, body.interviewer)
    )


# Clean-up tasks run to the end even if the request that started them is cancelled.
_cleanups: set[asyncio.Future] = set()


def _keep(task: asyncio.Future) -> asyncio.Future:
    _cleanups.add(task)
    task.add_done_callback(_cleanups.discard)
    task.add_done_callback(lambda t: t.cancelled() or t.exception())  # never "unretrieved"
    return task


async def _to_the_end[T](work: Coroutine[Any, Any, T]) -> T:
    """Runs `work` in its own task to its end, even if this task is cancelled
    meanwhile: then the cancellation goes on once it is done. The caller's
    clean-up is over when this returns, so whoever awaits the caller can tear
    down what `work` uses (a database session)."""
    task = _keep(asyncio.ensure_future(work))
    interrupted = False
    while not task.done():
        try:
            await asyncio.shield(task)
        except asyncio.CancelledError:
            interrupted = True
        except Exception:
            break  # it failed: raised below, unless this task is being cancelled
    if interrupted:
        raise asyncio.CancelledError
    return task.result()


async def _wait_out(future: asyncio.Future) -> None:
    """Waits until `future` is done, even if this task is cancelled meanwhile
    (any number of times): then the cancellation goes on once it is."""
    interrupted = False
    while not future.done():
        try:
            await asyncio.wait({future})
        except asyncio.CancelledError:
            interrupted = True
    if interrupted:
        raise asyncio.CancelledError


logger = logging.getLogger(__name__)

# Tries at freeing a slot no call used, and the pause before each retry (seconds).
RELEASE_TRIES = 3
RELEASE_BACKOFF = 0.05


async def _release(repo: Repository, call_id: int) -> None:
    """Frees a slot no call used, trying again (each try in a fresh transaction)
    if the database fails. Never raises: a slot that can't be freed stays used
    until its hour is up, and is logged; the caller's own outcome stands."""
    for attempt in range(RELEASE_TRIES):
        try:
            await repo.release_voice_call(call_id=call_id)
            return
        except Exception:
            if attempt == RELEASE_TRIES - 1:
                logger.warning(
                    "Could not free voice call %s after %d tries",
                    call_id,
                    RELEASE_TRIES,
                    exc_info=True,
                )
                return
            await asyncio.sleep(RELEASE_BACKOFF * 2**attempt)


async def _hold(repo: Repository, call_id: int, *, held: bool = False) -> bool:
    """Counts a call that may have started for its whole hour, trying again
    (each try in a fresh transaction) if the database fails, and says whether it
    is held. Never raises. A call that isn't held (its reservation lapsed, or the
    database failed every try, which is logged) stops counting when its
    reservation lapses, so it must not be handed to the browser: without OpenAI's
    answer the browser can't connect it, and it carries no audio. A reservation
    made `held` (by the function from before #113's migration) needs no hold."""
    if held:
        return True
    for attempt in range(RELEASE_TRIES):
        try:
            ok = await repo.hold_voice_call(call_id=call_id)
        except Exception:
            if attempt == RELEASE_TRIES - 1:
                logger.warning(
                    "Could not hold voice call %s after %d tries: it is not handed over",
                    call_id,
                    RELEASE_TRIES,
                    exc_info=True,
                )
                return False
            await asyncio.sleep(RELEASE_BACKOFF * 2**attempt)
            continue
        if not ok:
            logger.warning(
                "Voice call %s lapsed before it was held: it is not handed over", call_id
            )
        return ok
    return False


async def _give_back(reserving: asyncio.Future, repo: Repository) -> None:
    """Releases a reservation nobody will use, once it has been made."""
    reservation = await reserving
    if reservation.call_id is not None:
        await _release(repo, reservation.call_id)


async def _abandon(opening: asyncio.Future, agent: VoiceAgentClient) -> None:
    """Gives up a call nobody will receive. Still opening, it is cancelled (and
    hangs up what it opened); already open, it is hung up here."""
    if not opening.done():
        opening.cancel()
    elif not opening.cancelled() and opening.exception() is None:
        await agent.hang_up_regardless(opening.result().call_id)


async def _stop(watcher: asyncio.Future) -> None:
    """Cancels the disconnect watcher and waits until it has stopped (to the end,
    even if this task is cancelled meanwhile: then the cancellation goes on)."""
    watcher.cancel()
    await _wait_out(watcher)  # raises only this task's own cancellation
    if not watcher.cancelled():
        watcher.exception()  # retrieved: a receive that failed needs no report


async def _until_disconnected(request: Request) -> None:
    """Returns once the client has gone (its body is read: nothing else can come)."""
    while (await request.receive())["type"] != "http.disconnect":
        pass


# Event-loop steps that let a disconnect already noted reach the watcher (its
# receive returns, then its task finishes).
_SETTLE_STEPS = 5
# How long the final send may take to return once the client is reported gone
# (seconds): the report may only mean the response is complete.
_FINAL_SEND_GRACE = 1.0
# The whole handover (the answer, then the end of the response) has this long:
# a send that stalls with the browser still connected doesn't hold the request,
# and its call, open forever.
_HANDOVER_SECONDS = 10.0


class HandoverStalledError(Exception):
    """A send of the handover stalled past its deadline with the browser still
    connected: raised so the server aborts the incomplete response, rather than
    leave the browser a truncated 201 (the call is hung up first)."""


class _HandOver(Response):
    """OpenAI's answer, sent to the browser. The call is the browser's only once
    the whole answer has been sent: if the browser is seen to leave before that,
    or sending fails or is cancelled, the call is hung up (its slot stays used,
    as for any call that was opened)."""

    def __init__(self, started: StartedCall, agent: VoiceAgentClient, gone: asyncio.Future):
        super().__init__(
            content=started.answer,
            status_code=status.HTTP_201_CREATED,
            media_type="application/sdp",
        )
        # No Content-Length: the response is chunked, so the browser's request
        # isn't complete (its fetch doesn't resolve) until the final, empty
        # send. A client that has the whole answer has it only once that send
        # went, and the call is hung up only if it didn't.
        self.raw_headers = [(k, v) for k, v in self.raw_headers if k != b"content-length"]
        self.call_id = started.call_id
        self.agent = agent
        self.gone = gone
        # Set by the task that sends the final message, as soon as it went: a
        # cancellation that lands just after can't make a delivered answer's
        # call look undelivered.
        self.delivered = False
        self.deadline = 0.0  # set when the handover starts

    async def _send(self, send: Any, message: dict, *, final: bool = False) -> bool:
        """Sends `message` unless the browser is seen to leave first: a send that
        stalls (the connection is gone, its buffer full) is then cancelled
        rather than waited on. True once it was sent.

        The final send is the handover: once it has returned, the whole answer
        went, whatever the server reports meanwhile (it reports the client gone
        as soon as a whole response is sent, even before the send returns).
        Seen gone while it is under way, it is given `_FINAL_SEND_GRACE` to
        return before it is cancelled. Every send ends by the handover's
        deadline: one still under way then is cancelled and didn't go, and with
        the browser still there the response is aborted (`HandoverStalledError`)."""
        if self.gone.done():
            return False

        async def deliver() -> bool:
            await send(message)
            if final:
                self.delivered = True
                return True
            # A server drops what is sent once the client has gone, so a
            # departure seen by the time the send returns means it didn't go.
            return not self.gone.done()

        sending = asyncio.ensure_future(deliver())
        try:
            remaining = max(0.0, self.deadline - asyncio.get_running_loop().time())
            await asyncio.wait(
                {sending, self.gone}, timeout=remaining, return_when=asyncio.FIRST_COMPLETED
            )
            if final and not sending.done() and self.gone.done():
                await asyncio.wait({sending}, timeout=_FINAL_SEND_GRACE)
        except BaseException:
            # Cancelled mid-send: nothing is decided until the send has unwound,
            # so a final send that went still marks the call delivered.
            sending.cancel()
            try:
                await _wait_out(sending)
            finally:
                if not sending.cancelled():
                    sending.exception()  # retrieved: this exception goes on instead
            raise
        if not sending.done():
            sending.cancel()
            await _wait_out(sending)
            if not sending.cancelled():
                sending.exception()  # retrieved: a stalled send that failed as it was cancelled
            if not self.gone.done():
                # Past the deadline, the browser still there: the response can't
                # be completed, and must not look complete.
                raise HandoverStalledError
            return False
        return sending.result()  # a send that failed raises here

    async def _still_here(self) -> bool:
        """Lets a disconnect the server already knows of reach the watcher."""
        for _ in range(_SETTLE_STEPS):
            await asyncio.sleep(0)
        return not self.gone.done()

    async def __call__(self, scope: Any, receive: Any, send: Any) -> None:
        self.deadline = asyncio.get_running_loop().time() + _HANDOVER_SECONDS
        try:
            start = {
                "type": "http.response.start",
                "status": self.status_code,
                "headers": self.raw_headers,
            }
            # The answer goes before the response is complete, then a moment
            # passes: a server that lost the connection drops a send without
            # failing it, and only reports the client gone once its receive
            # runs. Gone before the response is complete means the browser
            # left, not that the response ended. Then the response ends.
            body = {"type": "http.response.body", "body": self.body, "more_body": True}
            if (
                await self._send(send, start)
                and await self._send(send, body)
                and await self._still_here()
            ):
                await self._send(send, {"type": "http.response.body", "body": b""}, final=True)
        finally:
            self.gone.cancel()
            if not self.delivered:
                await _to_the_end(self.agent.hang_up_regardless(self.call_id))


async def _open_voice_call(
    repo: Repository,
    agent: VoiceAgentClient,
    session_id: uuid.UUID,
    reservation_id: int,
    offer: str,
    config: dict,
    user_id: uuid.UUID,
    held: bool = False,
) -> StartedCall:
    """Opens the reserved call and confirms the interview is still on. Cancelled,
    it hangs up a call OpenAI had named, and the slot stays used unless nothing
    of the request had been sent."""
    sending = False
    refused = False

    def may_have_sent() -> None:
        nonlocal sending
        sending = True

    def was_refused() -> None:
        nonlocal refused
        refused = True

    try:
        started = await agent.start_call(
            offer, config, user_id, on_sending=may_have_sent, on_refused=was_refused
        )
    except asyncio.CancelledError:
        if not sending or refused:
            # Nothing reached OpenAI, or OpenAI refused it (the request was
            # cancelled while the refusal closed): no call started, so the slot
            # is free again.
            # To the end, even if cancelled again: the request's database
            # session is torn down only once this task is done.
            await _to_the_end(_release(repo, reservation_id))
        else:
            # A call may have started: it counts for its hour.
            await _to_the_end(_hold(repo, reservation_id, held=held))
        raise
    except VoiceAgentError as exc:
        # Give the slot back only when no call can have started, and hold it
        # otherwise: to the end, even if the browser leaves (and this is
        # cancelled) meanwhile.
        if not exc.call_may_exist:
            await _to_the_end(_release(repo, reservation_id))
        else:
            await _to_the_end(_hold(repo, reservation_id, held=held))
        if isinstance(exc, KeyRejectedError):
            raise key_rejected() from exc
        raise HTTPException(
            status.HTTP_502_BAD_GATEWAY, detail="Could not start the voice interviewer"
        ) from exc
    # OpenAI opened the call: it is handed over only once it counts for its hour.
    # The hold runs to its end; a request cancelled meanwhile hangs the call up,
    # and so does a hold that fails or comes too late (the reservation lapsed and
    # its slot may have gone to another call): the browser never gets the answer,
    # so the call can't connect.
    try:
        counted = await _to_the_end(_hold(repo, reservation_id, held=held))
    except BaseException:
        await agent.hang_up_regardless(started.call_id)
        raise
    if not counted:
        await agent.hang_up_regardless(started.call_id)
        raise HTTPException(
            status.HTTP_502_BAD_GATEWAY, detail="Could not start the voice interviewer"
        )
    # The interview may have finished while OpenAI opened the call (the reservation
    # had already committed). Read again under the interview row's lock: a
    # completion either committed first, and the call is hung up, or waits for
    # this read, so the call started before the interview finished, as any call
    # that is open when the student ends the interview.
    try:
        async with asyncio.timeout(CONFIRM_SECONDS):
            active = await repo.confirm_voice_call(session_id=session_id)
    except BaseException as exc:
        # Unknown whether the interview is still on (the read failed or stalled,
        # or the request was cancelled during it): the call can't be handed
        # over, so it is hung up (its slot stays used), even while being cancelled.
        await agent.hang_up_regardless(started.call_id)
        if isinstance(exc, TimeoutError):
            raise HTTPException(
                status.HTTP_502_BAD_GATEWAY, detail="Could not start the voice interviewer"
            ) from exc
        raise
    if not active:
        await agent.hang_up_regardless(started.call_id)
        raise HTTPException(status.HTTP_409_CONFLICT, detail=NOT_ACTIVE)
    return started


@router.post(
    "/{session_id}/voice-call",
    status_code=status.HTTP_201_CREATED,
    response_class=Response,
    responses={201: {"content": {"application/sdp": {}}, "description": "OpenAI's SDP answer"}},
)
async def start_voice_call(
    session_id: uuid.UUID,
    request: Request,
    user: CurrentUserDep,
    repo: RepositoryDep,
    agent: VoiceAgentClientDep,
    voice: Voice = DEFAULT_VOICE,
    interviewer: Interviewer = "standard",
) -> Response:
    """Starts the live voice call: takes the browser's WebRTC offer (``application/sdp``),
    opens the Realtime call with the request's OpenAI key and this interview's config, and
    returns OpenAI's SDP answer. Each call is counted against the hourly caps."""
    # Media types are case-insensitive (RFC 9110 §8.3.1).
    if request.headers.get("content-type", "").split(";")[0].strip().lower() != "application/sdp":
        raise HTTPException(
            status.HTTP_415_UNSUPPORTED_MEDIA_TYPE,
            detail="Send the WebRTC offer as application/sdp",
        )
    raw = await read_capped(request, MAX_OFFER_BYTES)
    session, material, earlier = await voice_material(repo, user, session_id)
    config = realtime_session(agent.settings, material, voice, earlier, interviewer)
    try:
        offer = raw.decode()
        # The browser receives OpenAI's events, the first of which echo the whole config.
        largest = session_update_bytes(config)
        check_offer(offer, largest_message=largest)
    except (UnicodeDecodeError, InvalidOfferError) as exc:
        raise HTTPException(
            status.HTTP_400_BAD_REQUEST, detail="Not a usable WebRTC offer"
        ) from exc
    try:
        agent.require_key()
    except VoiceAgentUnavailableError as exc:
        raise HTTPException(status.HTTP_503_SERVICE_UNAVAILABLE, detail=NOT_CONFIGURED) from exc
    # The whole offer is in: from now on the browser may leave (close the tab),
    # and then nothing is started for it.
    gone = asyncio.ensure_future(_until_disconnected(request))
    # The reservation commits in its own task: a request cancelled, or a browser
    # that leaves, while the commit is acknowledged lets it finish, then gives
    # the slot back (no call was started for it).
    reserving = _keep(
        asyncio.ensure_future(
            repo.reserve_voice_call(
                session_id=session.id,
                user_id=user.id,
                per_session=agent.settings.realtime_calls_per_session_hour,
                per_user=agent.settings.realtime_calls_per_user_hour,
                attempts_per_user=agent.settings.realtime_attempts_per_user_hour,
            )
        )
    )
    try:
        await asyncio.wait({reserving, gone}, return_when=asyncio.FIRST_COMPLETED)
    except BaseException:
        with contextlib.suppress(BaseException):
            await _stop(gone)
        with contextlib.suppress(Exception):
            await _to_the_end(_give_back(reserving, repo))
        raise
    if gone.done():
        # The browser left while the slot was being reserved: OpenAI is never
        # called, and the slot, once it is granted, is given back.
        with contextlib.suppress(Exception):
            await _to_the_end(_give_back(reserving, repo))
        return Response(status_code=499)
    try:
        try:
            reservation = reserving.result()
        except InterviewNotActiveError as exc:
            # It finished after voice_material() looked.
            raise HTTPException(status.HTTP_409_CONFLICT, detail=NOT_ACTIVE) from exc
        except VoiceCallTimeoutError as exc:
            # The database was too slow to record the call: none is started.
            raise HTTPException(
                status.HTTP_503_SERVICE_UNAVAILABLE,
                detail="The voice interviewer is busy. Try again shortly.",
                headers={"Retry-After": "5"},
            ) from exc
        if reservation.call_id is None:
            raise HTTPException(
                status.HTTP_429_TOO_MANY_REQUESTS,
                detail="Too many voice calls started. Try again later.",
                headers={"Retry-After": str(reservation.retry_after or 60)},
            )
    except BaseException:
        await _stop(gone)
        raise
    # The browser may leave while OpenAI opens the call: then the call is never
    # handed over, so stop opening it and hang up what was opened.
    opening = _keep(
        asyncio.ensure_future(
            _open_voice_call(
                repo,
                agent,
                session.id,
                reservation.call_id,
                offer,
                config,
                user.id,
                held=reservation.held,
            )
        )
    )
    try:
        await asyncio.wait({opening, gone}, return_when=asyncio.FIRST_COMPLETED)
    except BaseException:
        # The request itself was cancelled: nobody will get the call either.
        with contextlib.suppress(BaseException):
            await _stop(gone)
        await _abandon(opening, agent)
        # Its clean-up (a hangup, a released slot) uses this request's database
        # session: it ends before the request's dependencies are torn down.
        await _wait_out(opening)
        raise
    if gone.done():
        # The browser left: the same clean-up, then a 499 nobody reads ("client closed request").
        await _abandon(opening, agent)
        await _wait_out(opening)
        return Response(status_code=499)
    try:
        started = opening.result()
    except BaseException:
        # No call to hand over (an error response follows): stop watching.
        await _stop(gone)
        raise
    # The browser still has to receive the answer, after this returns: the
    # response keeps watching for it to leave until then.
    return _HandOver(started, agent, gone)


@router.post("/{session_id}/complete")
async def complete_session(
    session_id: uuid.UUID,
    user: CurrentUserDep,
    repo: RepositoryDep,
    scorer: ScoringClientDep,
) -> Feedback:
    """Ends the session and scores it. Safe to call again: a scored session
    returns its feedback; a failed one is re-scored. With nothing answered, the
    report says so without calling OpenAI."""
    session = await owned_session(repo, user, session_id)

    if session.status == "scored":
        feedback = await repo.get_feedback(session_id=session.id)
        if feedback is not None:
            return feedback

    # Ended first: `add_turns` saves nothing more, so the transcript is whole.
    if session.status == "active":
        await repo.set_session_status(session_id=session.id, status="completed")

    transcript = await repo.get_transcript(session_id=session.id)
    material = await repo.get_scoring_material(session_id=session.id)
    if answered_nothing(material, transcript):
        return await repo.save_feedback(
            session_id=session.id,
            draft=unanswered_report(material, transcript),
            model=NOTHING_SCORED,
        )
    await repo.release()
    try:
        draft = await scorer.score(material, transcript)
    except ScoringUnavailableError as exc:
        raise HTTPException(
            status.HTTP_503_SERVICE_UNAVAILABLE, detail="Scoring is not configured"
        ) from exc
    except KeyRejectedError:
        await repo.set_session_status(session_id=session.id, status="failed")
        raise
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
