"""The live voice interviewer: an OpenAI Realtime voice agent.

The browser runs the Agents SDK's ``RealtimeSession`` over WebRTC. It never sees the
OpenAI key: it asks this server for a short-lived client secret, minted with the
session config below (``POST /v1/realtime/client_secrets``), and applies that same
config when it connects.

The interviewer's system prompt (``prompts/voice_interviewer.md``) follows OpenAI's realtime
prompting guide: short labelled sections, bullet rules, sample phrases with a
variety rule, explicit unclear-audio handling and per-tool usage rules. The two
tools it names, ``next_question`` and ``end_interview``, are defined in the browser
(``frontend/src/lib/interview/voice-agent.ts``), which also sends the messages that
start with ``[Interview app]``.
"""

import logging
import re
import threading
import time
from collections import deque
from html.parser import HTMLParser
from pathlib import Path
from typing import Annotated, Any

import httpx
from fastapi import Depends, Request

from app.config import Settings
from app.schemas import InterviewMaterial, Question, Voice

logger = logging.getLogger(__name__)

# The secret only has to last until the browser connects: the microphone prompt and
# the WebRTC handshake (the browser gives up after a minute). Once connected, the
# call can run for the Realtime API's 60-minute session limit, so how many secrets
# a student can mint is capped too (`GrantLimiter`).
SECRET_TTL_SECONDS = 120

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
    """Minting the client secret failed."""


# Bank text is plain (maths in LaTeX, so `<` and `>` are real symbols). A few
# submissions and imported teasers use this small set of bare tags (no attributes,
# so `a<b and b>c` is not mistaken for one); only text that carries one is read as HTML.
HTML_TAG = re.compile(r"</?(?:p|br|b|strong|i|em|u|ul|ol|li|sup|sub|code)\s*/?>", re.I)


class _TextOnly(HTMLParser):
    def __init__(self) -> None:
        super().__init__(convert_charrefs=True)
        self.parts: list[str] = []

    def handle_data(self, data: str) -> None:
        self.parts.append(data)

    def handle_starttag(self, tag: str, attrs: list) -> None:
        self.parts.append(" ")

    def handle_endtag(self, tag: str) -> None:
        self.parts.append(" ")


def plain_text(text: str) -> str:
    """The text a person reads: HTML converted only when the text is HTML."""
    if not HTML_TAG.search(text):
        return text
    parser = _TextOnly()
    parser.feed(text)
    parser.close()
    return "".join(parser.parts)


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


class VoiceAgentClient:
    def __init__(self, settings: Settings, transport: httpx.AsyncBaseTransport | None = None):
        self.settings = settings
        self.transport = transport

    async def mint(self, session: dict) -> tuple[str, int]:
        """Returns a client secret (``ek_…``) for this session config and its expiry."""
        if self.settings.openai_api_key is None:
            raise VoiceAgentUnavailableError("OPENAI_API_KEY is not set")
        payload = {
            "expires_after": {"anchor": "created_at", "seconds": SECRET_TTL_SECONDS},
            "session": session,
        }
        headers = {"Authorization": f"Bearer {self.settings.openai_api_key.get_secret_value()}"}
        try:
            async with httpx.AsyncClient(
                base_url=self.settings.openai_base_url, transport=self.transport, timeout=30
            ) as client:
                response = await client.post(
                    "/realtime/client_secrets", json=payload, headers=headers
                )
        except httpx.HTTPError as exc:
            raise VoiceAgentError("Could not reach OpenAI") from exc
        if response.status_code != 200:
            logger.warning("OpenAI client secret call failed with status %s", response.status_code)
            raise VoiceAgentError(f"OpenAI returned {response.status_code}")
        try:
            body = response.json()
        except ValueError as exc:
            raise VoiceAgentError("OpenAI returned an unexpected client secret") from exc
        value = body.get("value") if isinstance(body, dict) else None
        expires_at = body.get("expires_at") if isinstance(body, dict) else None
        # bool is an int in Python, so it is ruled out by name.
        if (
            not isinstance(value, str)
            or not value.strip()
            or not isinstance(expires_at, int)
            or isinstance(expires_at, bool)
            or expires_at <= 0
        ):
            raise VoiceAgentError("OpenAI returned an unexpected client secret")
        return value, expires_at


class TooManyGrantsError(Exception):
    """The student has started too many voice calls recently."""

    def __init__(self, retry_after: int):
        super().__init__(f"Try again in {retry_after} s")
        self.retry_after = retry_after


class GrantLimiter:
    """Caps how many client secrets are minted per interview and per student.

    Each secret can start a call that runs (and is billed) for up to an hour, so
    an interview gets a few secrets an hour (the first call, plus reconnects after
    a drop or a reload) and a student a few interviews' worth. A sliding window
    in this process; check and record happen under one lock, so concurrent
    requests can't both take the last slot. With several server processes each
    keeps its own count.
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

    def _recent(self, book: dict[Any, deque[float]], key: Any, now: float) -> deque[float]:
        times = book.setdefault(key, deque())
        while times and times[0] <= now - self.window:
            times.popleft()
        return times

    def take(self, user_id: Any, session_id: Any) -> float:
        """Records one grant, or raises `TooManyGrantsError`. Returns its stamp for `give_back`."""
        with self._lock:
            now = self.clock()
            by_session = self._recent(self._sessions, session_id, now)
            by_user = self._recent(self._users, user_id, now)
            limits = ((by_session, self.per_session), (by_user, self.per_user))
            full = [times for times, cap in limits if len(times) >= cap]
            if full:
                oldest = max(t[0] for t in full)
                raise TooManyGrantsError(max(1, int(oldest + self.window - now) + 1))
            by_session.append(now)
            by_user.append(now)
            return now

    def give_back(self, user_id: Any, session_id: Any, stamp: float) -> None:
        """Undoes `take` when no secret was minted after all (OpenAI failed)."""
        with self._lock:
            for book, key in ((self._sessions, session_id), (self._users, user_id)):
                times = book.get(key)
                if times and stamp in times:
                    times.remove(stamp)


def get_grant_limiter(request: Request) -> GrantLimiter:
    return request.app.state.voice_grants


GrantLimiterDep = Annotated[GrantLimiter, Depends(get_grant_limiter)]


def get_voice_agent_client(request: Request) -> VoiceAgentClient:
    return VoiceAgentClient(request.app.state.settings)


VoiceAgentClientDep = Annotated[VoiceAgentClient, Depends(get_voice_agent_client)]
