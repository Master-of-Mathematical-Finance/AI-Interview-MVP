"""The live voice interviewer: an OpenAI Realtime voice agent.

The browser runs the Agents SDK's ``RealtimeSession`` over WebRTC, but it never
holds an OpenAI credential, not even a short-lived one. It sends its WebRTC offer
to this server, which opens the call with the server's key and the session config
below (OpenAI's unified interface, ``POST /v1/realtime/calls``) and returns
OpenAI's answer. So every call starts here, where it is authorised and counted
(`CallLimiter`). The browser gets the same config to apply when it connects.

The interviewer's system prompt (``prompts/voice_interviewer.md``) follows OpenAI's realtime
prompting guide: short labelled sections, bullet rules, sample phrases with a
variety rule, explicit unclear-audio handling and per-tool usage rules. The two
tools it names, ``next_question`` and ``end_interview``, are defined in the browser
(``frontend/src/lib/interview/voice-agent.ts``), which also sends the messages that
start with ``[Interview app]``.
"""

import hashlib
import html
import json
import logging
import re
import threading
import time
from collections import deque
from pathlib import Path
from typing import Annotated, Any
from urllib.parse import urlsplit

import httpx
from fastapi import Depends, Request

from app.config import Settings
from app.schemas import InterviewMaterial, Question, Voice

logger = logging.getLogger(__name__)

# A WebRTC offer or answer is a few kB; anything far larger is not one.
MAX_OFFER_BYTES = 32_768

# Transcription models that take a keyword list and a list of languages; older
# ones take a single language.
KEYWORD_TRANSCRIBERS = {"gpt-live-transcribe", "gpt-transcribe"}

TRANSCRIPTION_PROMPT = (
    "A mock job interview for quantitative finance roles. The candidate answers "
    "probability, statistics, maths, derivatives pricing, markets, coding and "
    "behavioural questions, often thinking aloud with numbers and formulas."
)

FINANCE_TERMS = [
    "Black-Scholes",
    "Itô's lemma",
    "Brownian motion",
    "martingale",
    "risk-neutral",
    "put-call parity",
    "delta hedging",
    "gamma",
    "vega",
    "theta",
    "implied volatility",
    "volatility smile",
    "Sharpe ratio",
    "VaR",
    "expected value",
    "variance",
    "covariance",
    "Monte Carlo",
    "Girsanov",
    "Kelly criterion",
    "bid-ask spread",
    "market making",
    "arbitrage",
    "duration",
    "convexity",
    "yield curve",
]

# The prompt template; {{track}}, {{count}}, {{plural}} and {{plan}} are filled per session.
INTERVIEWER_PROMPT = (Path(__file__).parent / "prompts" / "voice_interviewer.md").read_text()

MAX_QUESTION_CHARS = 1500  # one bank question is far shorter; this bounds user submissions


class VoiceAgentUnavailableError(Exception):
    """OpenAI is not configured on this server."""


class VoiceAgentError(Exception):
    """Starting the Realtime call failed."""

    def __init__(self, message: str, *, call_may_exist: bool = False):
        super().__init__(message)
        # True when a billed call might have started anyway (so it still counts).
        self.call_may_exist = call_may_exist


# Bank text is plain (maths in LaTeX, so `<` and `>` are real symbols). A few
# submissions and imported teasers use this small set of bare tags (no attributes,
# so `a<b and b>c` is not mistaken for one). Only those tags are removed, and only
# text that carries one has its entities (`&lt;`, `&amp;`) decoded; every other
# angle bracket is kept as written.
HTML_TAG = re.compile(r"</?(?:p|br|b|strong|i|em|u|ul|ol|li|sup|sub|code)\s*/?>", re.I)


def plain_text(text: str) -> str:
    """The text a person reads: the known tags removed when the text uses them."""
    if not HTML_TAG.search(text):
        return text
    return html.unescape(HTML_TAG.sub(" ", text))


def quoted(text: str, limit: int = MAX_QUESTION_CHARS) -> str:
    """Text as one bounded, quoted line, LaTeX kept for reading.

    The «…» quotes mark it as data for the model; any in the text are swapped
    for ordinary quotes so it can't close the quote and talk to the model, and
    line breaks are folded so it can't start a new line of the prompt.
    """
    text = plain_text(text).replace("«", '"').replace("»", '"')
    text = re.sub(r"\s+", " ", text).strip()
    if len(text) > limit:
        text = text[:limit].rstrip() + "…"
    return f"«{text}»"


def question_text(question: Question) -> str:
    """The question as the interviewer reads it (a brain teaser's title leads)."""
    if question.title and question.source == "brainteaser":
        return quoted(f"{question.title}. {question.prompt}")
    return quoted(question.prompt)


def question_plan(material: InterviewMaterial) -> str:
    lines: list[str] = []
    for number, question in enumerate(material.questions, start=1):
        about = ", ".join(
            f"{name}: {quoted(value, 80)}"
            for name, value in (
                ("topic", question.topic),
                ("firm", question.firm),
                ("round", question.round),
            )
            if value and value.strip()
        )
        lines.append(f"{number}. {question_text(question)} ({about})")
        follow_ups = [quoted(f, 300) for f in question.follow_ups if f.strip()][:3]
        if follow_ups:
            lines.append(f"   - Follow-ups you may use: {'; '.join(follow_ups)}")
        if question.hint and question.hint.strip():
            lines.append(f"   - Nudge for a stuck candidate: {quoted(question.hint, 400)}")
    return "\n".join(lines)


def interviewer_instructions(material: InterviewMaterial) -> str:
    """The voice interviewer's system prompt for one session.

    Never includes reference answers, rubrics or worked solutions: those are for
    scoring only, and the candidate's browser receives this prompt.
    """
    count = len(material.questions)
    plural = "question" if count == 1 else "questions"
    return (
        INTERVIEWER_PROMPT.replace("{{track}}", quoted(material.track.name, 200))
        .replace("{{count}}", str(count))
        .replace("{{plural}}", plural)
        .replace("{{plan}}", question_plan(material))
    )


def transcription_config(model: str) -> dict[str, Any]:
    config: dict[str, Any] = {"model": model, "prompt": TRANSCRIPTION_PROMPT}
    if model in KEYWORD_TRANSCRIBERS:
        config["keywords"] = FINANCE_TERMS
        config["languages"] = ["en"]
    else:
        config["language"] = "en"
    return config


def realtime_session(settings: Settings, material: InterviewMaterial, voice: Voice) -> dict:
    """The Realtime session config, in OpenAI's shape, for one interview."""
    session: dict[str, Any] = {
        "type": "realtime",
        "model": settings.realtime_model,
        "instructions": interviewer_instructions(material),
        "output_modalities": ["audio"],
        "audio": {
            "input": {
                "transcription": transcription_config(settings.realtime_transcription_model),
                # Most students use a laptop mic or headphones close to the mouth.
                "noise_reduction": {"type": "near_field"},
                # Low eagerness waits longest (up to 8 s) before deciding the candidate
                # has finished, which suits people thinking aloud through maths.
                "turn_detection": {
                    "type": "semantic_vad",
                    "eagerness": "low",
                    "create_response": True,
                    "interrupt_response": True,
                },
            },
            "output": {"voice": voice},
        },
    }
    if settings.realtime_reasoning_effort:
        session["reasoning"] = {"effort": settings.realtime_reasoning_effort}
    return session


class InvalidOfferError(Exception):
    """The browser's WebRTC offer is not one this server will forward."""


_DIRECTIONS = ("sendrecv", "sendonly", "recvonly", "inactive")
_CALL_ID = re.compile(r"^/v1/realtime/calls/(rtc_[A-Za-z0-9_-]+)$")


def _sdp_sections(sdp: str) -> tuple[list[str], list[list[str]]]:
    """The session-level lines and each media section's lines (its `m=` line first)."""
    session: list[str] = []
    media: list[list[str]] = []
    for line in (line.strip() for line in sdp.splitlines()):
        if not line:
            continue
        if line.startswith("m="):
            media.append([line])
        elif media:
            media[-1].append(line)
        else:
            session.append(line)
    return session, media


def _has(name: str, *scopes: list[str]) -> bool:
    return any(line.startswith(f"a={name}:") for scope in scopes for line in scope)


def _direction(session: list[str], section: list[str]) -> str:
    """The section's direction; a media-level attribute wins over the session's."""
    for scope in (section, session):
        for line in scope:
            if line[2:] in _DIRECTIONS and line.startswith("a="):
                return line[2:]
    return "sendrecv"


def check_sdp(sdp: str) -> None:
    """Checks an offer or an answer is a complete WebRTC description of one voice
    call: required session fields; exactly one live, two-way audio stream over
    DTLS-SRTP; at most one data-channel transport (SCTP over DTLS; SDP can't
    limit how many logical channels open on it); no other media; and the ICE
    credentials and DTLS fingerprint every section needs to connect."""
    if len(sdp.encode()) > MAX_OFFER_BYTES or not sdp.startswith("v=0"):
        raise InvalidOfferError("Not a WebRTC session description")
    session, media = _sdp_sections(sdp)
    for field in ("o=", "s=", "t="):
        if not any(line.startswith(field) for line in session):
            raise InvalidOfferError(f"Missing {field[0]}= line")
    kinds = [section[0].split()[0][2:] for section in media]
    if kinds.count("audio") != 1 or kinds.count("application") > 1:
        raise InvalidOfferError("Expected one audio stream and at most one data channel")
    if set(kinds) - {"audio", "application"}:
        raise InvalidOfferError("Only audio and a data channel are allowed")
    for section in media:
        parts = section[0].split()
        if len(parts) < 4 or not parts[1].isdigit() or int(parts[1]) == 0:
            raise InvalidOfferError("A media section has no usable port")
        kind, proto, formats = parts[0][2:], parts[2], parts[3:]
        if kind == "audio":
            if proto != "UDP/TLS/RTP/SAVPF" or not all(f.isdigit() for f in formats):
                raise InvalidOfferError("Audio must be RTP over DTLS-SRTP")
            if _direction(session, section) != "sendrecv":
                raise InvalidOfferError("Audio must flow both ways")
        elif proto != "UDP/DTLS/SCTP" or formats != ["webrtc-datachannel"]:
            raise InvalidOfferError("The data channel must be SCTP over DTLS")
        for name in ("ice-ufrag", "ice-pwd", "fingerprint"):
            if not _has(name, session, section):
                raise InvalidOfferError(f"Missing a={name}")


def check_offer(sdp: str) -> None:
    """The browser's offer must describe one voice call (`check_sdp`)."""
    check_sdp(sdp)


def safety_identifier(user_id: Any) -> str:
    """A stable, non-reversible id for the student, so OpenAI can flag abuse per user."""
    return hashlib.sha256(f"superday:{user_id}".encode()).hexdigest()


class VoiceAgentClient:
    def __init__(self, settings: Settings, transport: httpx.AsyncBaseTransport | None = None):
        self.settings = settings
        self.transport = transport

    def require_key(self) -> None:
        if self.settings.openai_api_key is None:
            raise VoiceAgentUnavailableError("OPENAI_API_KEY is not set")

    def _client(self) -> httpx.AsyncClient:
        return httpx.AsyncClient(
            base_url=self.settings.openai_base_url,
            transport=self.transport,
            timeout=15,
            follow_redirects=False,
        )

    def _auth(self) -> dict[str, str]:
        self.require_key()
        assert self.settings.openai_api_key is not None
        return {"Authorization": f"Bearer {self.settings.openai_api_key.get_secret_value()}"}

    async def start_call(self, offer_sdp: str, session: dict, user_id: Any) -> str:
        """Opens a Realtime call for the browser's WebRTC offer with this session
        config (OpenAI's unified interface) and returns OpenAI's SDP answer.

        On failure, `VoiceAgentError.call_may_exist` says whether a call might
        have started anyway (the request reached OpenAI but the outcome is
        unknown, or the answer was unusable). A known call is hung up.
        """
        headers = {
            **self._auth(),
            "Accept": "application/sdp",
            "OpenAI-Safety-Identifier": safety_identifier(user_id),
        }
        form = {"sdp": (None, offer_sdp), "session": (None, json.dumps(session))}
        async with self._client() as client:
            try:
                response = await client.post("/realtime/calls", files=form, headers=headers)
            except (httpx.ConnectError, httpx.ConnectTimeout, httpx.PoolTimeout) as exc:
                # Never reached OpenAI: no call.
                raise VoiceAgentError("Could not reach OpenAI") from exc
            except httpx.HTTPError as exc:
                # Sent, but no answer came back: a call may have started.
                raise VoiceAgentError("No answer from OpenAI", call_may_exist=True) from exc
            if not 200 <= response.status_code < 300:
                # OpenAI refused (or redirected) the request: no call.
                logger.warning("OpenAI realtime call failed with status %s", response.status_code)
                raise VoiceAgentError(f"OpenAI returned {response.status_code}")
            try:
                check_sdp(response.text)
            except InvalidOfferError as exc:
                call_id = self._call_id(response.headers.get("location"))
                if call_id:
                    await self._hang_up(client, call_id)
                raise VoiceAgentError(
                    "OpenAI returned an unusable answer", call_may_exist=True
                ) from exc
            return response.text

    @staticmethod
    def _call_id(location: str | None) -> str | None:
        if not location:
            return None
        match = _CALL_ID.match(urlsplit(location).path)
        return match.group(1) if match else None

    async def _hang_up(self, client: httpx.AsyncClient, call_id: str) -> None:
        """Best effort: ends a call the browser can't use."""
        try:
            await client.post(f"/realtime/calls/{call_id}/hangup", headers=self._auth())
        except httpx.HTTPError:
            logger.warning("Could not hang up an unusable realtime call")


def get_voice_agent_client(request: Request) -> VoiceAgentClient:
    return VoiceAgentClient(request.app.state.settings)


VoiceAgentClientDep = Annotated[VoiceAgentClient, Depends(get_voice_agent_client)]


class TooManyCallsError(Exception):
    """The student has started too many voice calls recently."""

    def __init__(self, retry_after: int):
        super().__init__(f"Try again in {retry_after} s")
        self.retry_after = retry_after


class CallLimiter:
    """Caps how many voice calls start per interview and per student.

    Every call starts through this server (the browser has no credential of its
    own), and each can run, billed, for up to an hour. So an interview gets a few
    calls an hour (the first, plus reconnects after a drop or a reload) and a
    student a few interviews' worth. A sliding window in this process: check and
    record happen under one lock, so concurrent requests can't both take the last
    slot; with several server processes each keeps its own count. Idle keys are
    removed, so memory stays bounded by the calls of the last window.
    """

    def __init__(
        self,
        per_session: int,
        per_user: int,
        window_seconds: int = 3600,
        clock=time.monotonic,
    ):
        self.per_session = per_session
        self.per_user = per_user
        self.window = window_seconds
        self.clock = clock
        self._lock = threading.Lock()
        self._sessions: dict[Any, deque[float]] = {}
        self._users: dict[Any, deque[float]] = {}
        self._swept = clock()

    def _recent(self, book: dict[Any, deque[float]], key: Any, now: float) -> deque[float]:
        """The key's calls inside the window, without adding an entry for a new key."""
        times = book.get(key)
        if times is None:
            return deque()
        while times and times[0] <= now - self.window:
            times.popleft()
        if not times:
            del book[key]
        return times

    def _sweep(self, now: float) -> None:
        """Drops keys whose calls have all left the window (at most once a window)."""
        if now - self._swept < self.window:
            return
        self._swept = now
        for book in (self._sessions, self._users):
            idle = [k for k, times in book.items() if not times or times[-1] <= now - self.window]
            for key in idle:
                del book[key]

    def take(self, user_id: Any, session_id: Any) -> float:
        """Records one call, or raises `TooManyCallsError`. Returns its stamp for `give_back`."""
        with self._lock:
            now = self.clock()
            self._sweep(now)
            by_session = self._recent(self._sessions, session_id, now)
            by_user = self._recent(self._users, user_id, now)
            limits = ((by_session, self.per_session), (by_user, self.per_user))
            full = [times for times, cap in limits if len(times) >= cap]
            if full:
                oldest = max(times[0] for times in full)
                raise TooManyCallsError(max(1, int(oldest + self.window - now) + 1))
            self._sessions.setdefault(session_id, by_session).append(now)
            self._users.setdefault(user_id, by_user).append(now)
            return now

    def give_back(self, user_id: Any, session_id: Any, stamp: float) -> None:
        """Undoes `take` when the call never started (OpenAI failed)."""
        with self._lock:
            for book, key in ((self._sessions, session_id), (self._users, user_id)):
                times = book.get(key)
                if times and stamp in times:
                    times.remove(stamp)
                if times is not None and not times:
                    del book[key]

    def keys(self) -> int:
        """How many interviews and students are being tracked (for tests and metrics)."""
        with self._lock:
            return len(self._sessions) + len(self._users)


def get_call_limiter(request: Request) -> CallLimiter:
    return request.app.state.voice_calls


CallLimiterDep = Annotated[CallLimiter, Depends(get_call_limiter)]
