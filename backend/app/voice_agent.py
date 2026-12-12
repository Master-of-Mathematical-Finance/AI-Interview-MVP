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

import httpx
from fastapi import Depends, Request

from app.config import Settings
from app.schemas import InterviewMaterial, Question, Voice

logger = logging.getLogger(__name__)

# A WebRTC offer is a few kB; anything far larger is not one.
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


def check_offer(sdp: str) -> None:
    """Accepts only what the voice call needs: one live audio stream, plus at most
    one data channel for the SDK's events. No video or other media."""
    if len(sdp.encode()) > MAX_OFFER_BYTES or not sdp.startswith("v=0"):
        raise InvalidOfferError("Not a WebRTC offer")
    media = [line.split() for line in sdp.splitlines() if line.startswith("m=")]
    kinds = [m[0][2:] for m in media if m]
    live_audio = [m for m in media if m[0] == "m=audio" and len(m) > 1 and m[1] != "0"]
    if len(live_audio) != 1 or kinds.count("audio") != 1:
        raise InvalidOfferError("The offer must carry exactly one audio stream")
    if kinds.count("application") > 1 or set(kinds) - {"audio", "application"}:
        raise InvalidOfferError("The offer may only carry audio and one data channel")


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

    async def start_call(self, offer_sdp: str, session: dict, user_id: Any) -> str:
        """Opens a Realtime call for the browser's WebRTC offer with this session
        config (OpenAI's unified interface) and returns OpenAI's SDP answer."""
        self.require_key()
        assert self.settings.openai_api_key is not None
        headers = {
            "Authorization": f"Bearer {self.settings.openai_api_key.get_secret_value()}",
            "Accept": "application/sdp",
            "OpenAI-Safety-Identifier": safety_identifier(user_id),
        }
        form = {"sdp": (None, offer_sdp), "session": (None, json.dumps(session))}
        try:
            async with httpx.AsyncClient(
                base_url=self.settings.openai_base_url,
                transport=self.transport,
                timeout=15,
                follow_redirects=False,
            ) as client:
                response = await client.post("/realtime/calls", files=form, headers=headers)
        except httpx.HTTPError as exc:
            raise VoiceAgentError("Could not reach OpenAI") from exc
        if response.status_code not in (200, 201):
            logger.warning("OpenAI realtime call failed with status %s", response.status_code)
            raise VoiceAgentError(f"OpenAI returned {response.status_code}")
        answer = response.text
        if not answer.startswith("v=0") or "\nm=audio " not in answer:
            raise VoiceAgentError("OpenAI returned an unexpected answer")
        return answer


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
