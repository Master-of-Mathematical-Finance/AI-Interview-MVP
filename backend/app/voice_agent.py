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

import html
import logging
import re
from pathlib import Path
from typing import Annotated, Any

import httpx
from fastapi import Depends, Request

from app.config import Settings
from app.schemas import InterviewMaterial, Question, Voice

logger = logging.getLogger(__name__)

# The secret only has to last until the browser connects; the call itself can then
# run for the Realtime API's 60-minute session limit.
SECRET_TTL_SECONDS = 600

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


def quoted(text: str, limit: int = MAX_QUESTION_CHARS) -> str:
    """Question text as one plain, quoted line: HTML stripped, LaTeX kept for reading.

    The «…» quotes mark it as data for the model; any in the text are swapped
    for ordinary quotes so a question can't close the quote and talk to the model.
    """
    text = re.sub(r"<[^>]+>", " ", text)  # brain teasers carry a little HTML
    text = html.unescape(text).replace("«", '"').replace("»", '"')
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
            part
            for part in (
                f"topic: {question.topic}",
                f"firm: {question.firm}" if question.firm else "",
                f"round: {question.round}" if question.round else "",
            )
            if part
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
            return str(body["value"]), int(body["expires_at"])
        except (ValueError, KeyError, TypeError) as exc:
            raise VoiceAgentError("OpenAI returned an unexpected client secret") from exc


def get_voice_agent_client(request: Request) -> VoiceAgentClient:
    return VoiceAgentClient(request.app.state.settings)


VoiceAgentClientDep = Annotated[VoiceAgentClient, Depends(get_voice_agent_client)]
