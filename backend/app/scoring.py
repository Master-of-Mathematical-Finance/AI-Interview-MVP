"""Scores an interview transcript against the questions' reference answers and rubrics.

Uses the OpenAI Responses API with a strict JSON schema, then validates the
result with Pydantic before anything is stored.
"""

import json
import logging
from typing import Annotated

import httpx
from fastapi import Depends, Request
from pydantic import ValidationError

from app.config import Settings
from app.schemas import FeedbackDraft, ScoringMaterial, TurnIn

logger = logging.getLogger(__name__)

_SCORE = {"type": "number", "minimum": 0, "maximum": 10}

FEEDBACK_SCHEMA: dict = {
    "type": "object",
    "additionalProperties": False,
    "required": ["overall_score", "summary", "question_scores", "next_steps"],
    "properties": {
        "overall_score": _SCORE,
        "summary": {"type": "string"},
        "question_scores": {
            "type": "array",
            "items": {
                "type": "object",
                "additionalProperties": False,
                "required": ["question_id", "topic", "score", "strengths", "improvements"],
                "properties": {
                    "question_id": {"type": ["string", "null"]},
                    "topic": {"type": "string"},
                    "score": _SCORE,
                    "strengths": {"type": "string"},
                    "improvements": {"type": "string"},
                },
            },
        },
        "next_steps": {"type": "array", "items": {"type": "string"}},
    },
}

SCORING_INSTRUCTIONS = """You are a senior quantitative finance interviewer grading a mock \
interview taken by a University of Toronto Master of Mathematical Finance student.
Grade only what the candidate actually said in the transcript. Use the reference answers and \
rubric criteria as the standard. Scores run from 0 to 10, where 7 means "would pass this \
question at a typical quant interview". Score each question that was asked; use the given \
question id, or null for questions that are not in the list. Be specific and concrete: \
strengths and improvements should cite what the candidate said. next_steps are 2 to 4 \
actionable study or practice items."""


class ScoringUnavailableError(Exception):
    """OpenAI is not configured on this server."""


class ScoringError(Exception):
    """The model call failed or returned unusable output."""


def build_scoring_input(material: ScoringMaterial, transcript: list[TurnIn]) -> str:
    questions = "\n\n".join(
        f"Question id: {q.id}\nTopic: {q.topic}"
        f"{f' (difficulty {q.difficulty}/5)' if q.difficulty else ''}\n"
        f"Question: {q.prompt}\n"
        f"Reference answer: {q.reference_answer or 'not provided'}\n"
        f"Rubric: {'; '.join(q.rubric) if q.rubric else 'not provided'}"
        for q in material.questions
    )
    lines = "\n".join(f"{turn.speaker.upper()}: {turn.content}" for turn in transcript)
    return f"Track: {material.track.name}\n\n# Questions\n\n{questions}\n\n# Transcript\n\n{lines}"


def _output_text(data: dict) -> str:
    for item in data.get("output", []):
        if item.get("type") != "message":
            continue
        for part in item.get("content", []):
            if part.get("type") == "output_text":
                return part["text"]
    raise ScoringError("No text output from the model")


class ScoringClient:
    def __init__(self, settings: Settings, transport: httpx.AsyncBaseTransport | None = None):
        self.settings = settings
        self.transport = transport

    @property
    def model(self) -> str:
        return self.settings.scoring_model

    async def score(self, material: ScoringMaterial, transcript: list[TurnIn]) -> FeedbackDraft:
        if self.settings.openai_api_key is None:
            raise ScoringUnavailableError("OPENAI_API_KEY is not set")

        payload = {
            "model": self.model,
            "instructions": SCORING_INSTRUCTIONS,
            "input": build_scoring_input(material, transcript),
            "text": {
                "format": {
                    "type": "json_schema",
                    "name": "interview_feedback",
                    "schema": FEEDBACK_SCHEMA,
                    "strict": True,
                }
            },
        }
        headers = {"Authorization": f"Bearer {self.settings.openai_api_key.get_secret_value()}"}
        try:
            async with httpx.AsyncClient(
                base_url=self.settings.openai_base_url, transport=self.transport, timeout=120
            ) as client:
                response = await client.post("/responses", json=payload, headers=headers)
        except httpx.HTTPError as exc:
            raise ScoringError("Could not reach OpenAI") from exc

        if response.status_code != 200:
            logger.warning("OpenAI responses call failed with status %s", response.status_code)
            raise ScoringError(f"OpenAI returned {response.status_code}")

        try:
            return FeedbackDraft.model_validate(json.loads(_output_text(response.json())))
        except (ValueError, ValidationError) as exc:
            logger.warning("Scoring model returned invalid feedback: %s", exc)
            raise ScoringError("Model returned invalid feedback") from exc


def get_scoring_client(request: Request) -> ScoringClient:
    return ScoringClient(request.app.state.settings)


ScoringClientDep = Annotated[ScoringClient, Depends(get_scoring_client)]
