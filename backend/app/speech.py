"""Reads interview questions aloud with OpenAI text-to-speech.

The browser asks for one question at a time; the OpenAI key never leaves the server.
"""

import html
import logging
import re
from typing import Annotated

import httpx
from fastapi import Depends, Request

from app.config import Settings
from app.openai_key import KeyRejectedError, request_settings
from app.schemas import Question, SpeechIntro, Voice

logger = logging.getLogger(__name__)

INTROS: dict[SpeechIntro, str] = {
    "none": "",
    "first": "Hi, thanks for joining. Let's get started. First question.",
    "next": "Thanks. Next question.",
    "last": "Thanks. Last question.",
}

VOICE_INSTRUCTIONS = (
    "You are a friendly, professional interviewer at a quantitative finance firm. "
    "Speak clearly at a calm, measured pace. Read maths naturally."
)

MAX_INPUT_CHARS = 4000  # the speech endpoint's input limit is 4096


class SpeechUnavailableError(Exception):
    """OpenAI is not configured on this server."""


class SpeechError(Exception):
    """The text-to-speech call failed."""


def spoken_text(question: Question, intro: SpeechIntro) -> str:
    """The words the interviewer says: an optional lead-in, then the question as plain text."""
    prompt = re.sub(r"<[^>]+>", " ", question.prompt)  # brain teasers carry a little HTML
    prompt = html.unescape(prompt).replace("$", "")  # $…$ marks maths for KaTeX
    prompt = re.sub(r"\s+", " ", prompt).strip()
    if question.title and question.source == "brainteaser":
        prompt = f"{question.title}. {prompt}"
    return f"{INTROS[intro]} {prompt}".strip()[:MAX_INPUT_CHARS]


class SpeechClient:
    def __init__(self, settings: Settings, transport: httpx.AsyncBaseTransport | None = None):
        self.settings = settings
        self.transport = transport

    async def speak(self, text: str, voice: Voice) -> bytes:
        if self.settings.openai_api_key is None:
            raise SpeechUnavailableError("OPENAI_API_KEY is not set")
        payload = {
            "model": self.settings.tts_model,
            "voice": voice,
            "input": text,
            "instructions": VOICE_INSTRUCTIONS,
            "response_format": "mp3",
        }
        headers = {"Authorization": f"Bearer {self.settings.openai_api_key.get_secret_value()}"}
        try:
            async with httpx.AsyncClient(
                base_url=self.settings.openai_base_url, transport=self.transport, timeout=60
            ) as client:
                response = await client.post("/audio/speech", json=payload, headers=headers)
        except httpx.HTTPError as exc:
            raise SpeechError("Could not reach OpenAI") from exc
        if response.status_code != 200:
            logger.warning("OpenAI speech call failed with status %s", response.status_code)
            if response.status_code == 401:
                raise KeyRejectedError
            raise SpeechError(f"OpenAI returned {response.status_code}")
        return response.content


def get_speech_client(request: Request) -> SpeechClient:
    return SpeechClient(request_settings(request))


SpeechClientDep = Annotated[SpeechClient, Depends(get_speech_client)]
