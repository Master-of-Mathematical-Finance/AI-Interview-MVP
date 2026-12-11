"""Mints short-lived OpenAI Realtime client secrets for the browser.

POST {openai_base_url}/realtime/client_secrets with the server's API key;
the browser only ever receives the ephemeral `value`.
"""

import logging
from typing import Annotated

import httpx
from fastapi import Depends, Request

from app.config import Settings

logger = logging.getLogger(__name__)


class RealtimeUnavailableError(Exception):
    """OpenAI is not configured on this server."""


class RealtimeUpstreamError(Exception):
    """OpenAI refused or failed the request."""


class RealtimeClient:
    def __init__(self, settings: Settings, transport: httpx.AsyncBaseTransport | None = None):
        self.settings = settings
        self.transport = transport

    async def create_client_secret(self, instructions: str) -> tuple[str, int, str]:
        """Returns (client secret, expires_at unix time, model)."""
        if self.settings.openai_api_key is None:
            raise RealtimeUnavailableError("OPENAI_API_KEY is not set")

        model = self.settings.realtime_model
        payload = {
            "expires_after": {
                "anchor": "created_at",
                "seconds": self.settings.realtime_secret_ttl_seconds,
            },
            "session": {
                "type": "realtime",
                "model": model,
                "instructions": instructions,
                "audio": {"output": {"voice": self.settings.realtime_voice}},
            },
        }
        headers = {"Authorization": f"Bearer {self.settings.openai_api_key.get_secret_value()}"}

        try:
            async with httpx.AsyncClient(
                base_url=self.settings.openai_base_url, transport=self.transport, timeout=15
            ) as client:
                response = await client.post(
                    "/realtime/client_secrets", json=payload, headers=headers
                )
        except httpx.HTTPError as exc:
            raise RealtimeUpstreamError("Could not reach OpenAI") from exc

        if response.status_code != 200:
            # Log the status only: OpenAI error bodies can echo request details.
            logger.warning("OpenAI client_secrets failed with status %s", response.status_code)
            raise RealtimeUpstreamError(f"OpenAI returned {response.status_code}")

        data = response.json()
        return data["value"], int(data["expires_at"]), data.get("session", {}).get("model", model)


def get_realtime_client(request: Request) -> RealtimeClient:
    return RealtimeClient(request.app.state.settings)


RealtimeClientDep = Annotated[RealtimeClient, Depends(get_realtime_client)]
