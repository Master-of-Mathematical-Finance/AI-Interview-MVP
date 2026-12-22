"""Whose OpenAI key a request runs on, and whether OpenAI accepts it.

Each student enters their own key: the browser sends it with every request that
calls OpenAI, in the `X-OpenAI-Key` header. It is used for that request only:
never stored, logged or returned. The server's `OPENAI_API_KEY` stands in for a
missing one in local development only (`ENVIRONMENT=development`).
"""

import logging
import re
from typing import Annotated

import httpx
from fastapi import Depends, HTTPException, Request, status
from pydantic import SecretStr

from app.config import Settings
from app.schemas import KeyStatus

logger = logging.getLogger(__name__)

KEY_HEADER = "X-OpenAI-Key"
# Printable ASCII, bounded: anything else can't be a key, and is never put in a header.
_KEY = re.compile(r"[!-~]{1,512}")

KEY_REJECTED = "OpenAI didn't accept this API key"
# Its own status, so a client can tell it from "signed out" (401), a passing
# failure (502) and no key at all (503).
KEY_REJECTED_STATUS = status.HTTP_424_FAILED_DEPENDENCY


class KeyRejectedError(Exception):
    """OpenAI answered 401: the key is wrong, revoked or expired."""


def key_rejected() -> HTTPException:
    return HTTPException(KEY_REJECTED_STATUS, detail=KEY_REJECTED)


def request_settings(request: Request) -> Settings:
    """The app's settings with the OpenAI key this request runs on: the
    student's, or the server's own in local development, or none."""
    settings: Settings = request.app.state.settings
    key = request.headers.get(KEY_HEADER, "").strip()
    if not key and settings.environment == "development" and settings.openai_api_key:
        key = settings.openai_api_key.get_secret_value().strip()
    if key and not _KEY.fullmatch(key):
        raise KeyRejectedError
    return settings.model_copy(update={"openai_api_key": SecretStr(key) if key else None})


async def post_to_openai(
    settings: Settings,
    transport: httpx.AsyncBaseTransport | None,
    path: str,
    payload: dict,
    *,
    seconds: float,
) -> httpx.Response:
    """OpenAI's answer, its body read only when it is a 200. Raises KeyRejectedError
    on a 401 as soon as its headers arrive, even if the connection then breaks."""
    assert settings.openai_api_key is not None
    headers = {"Authorization": f"Bearer {settings.openai_api_key.get_secret_value()}"}
    code: int | None = None
    try:
        async with (
            httpx.AsyncClient(
                base_url=settings.openai_base_url, transport=transport, timeout=seconds
            ) as client,
            client.stream("POST", path, json=payload, headers=headers) as response,
        ):
            code = response.status_code
            if code == 200:
                await response.aread()
    except httpx.HTTPError:
        if code != 401:
            raise
    if code == 401:
        raise KeyRejectedError
    return response


class KeyCheckClient:
    def __init__(self, settings: Settings, transport: httpx.AsyncBaseTransport | None = None):
        self.settings = settings
        self.transport = transport

    async def check(self) -> KeyStatus:
        """Asks OpenAI for its model list, which is free: 401 means the key is
        rejected. Any other failure says nothing about the key."""
        assert self.settings.openai_api_key is not None
        headers = {"Authorization": f"Bearer {self.settings.openai_api_key.get_secret_value()}"}
        code: int | None = None
        try:
            async with (
                httpx.AsyncClient(
                    base_url=self.settings.openai_base_url, transport=self.transport, timeout=15
                ) as client,
                client.stream("GET", "/models", headers=headers) as response,
            ):
                code = response.status_code  # the answer: the body is never read
        except httpx.HTTPError:
            if code is None:
                return "unknown"
        if code == 200:
            return "valid"
        if code == 401:
            return "rejected"
        logger.warning("OpenAI key check failed with status %s", code)
        return "unknown"


def get_key_check_client(request: Request) -> KeyCheckClient | None:
    """None for a key that can't be one: it is rejected without asking OpenAI."""
    try:
        return KeyCheckClient(request_settings(request))
    except KeyRejectedError:
        return None


KeyCheckClientDep = Annotated[KeyCheckClient | None, Depends(get_key_check_client)]
