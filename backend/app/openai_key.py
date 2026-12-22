"""Whose OpenAI key a request runs on, and whether OpenAI accepts it.

Each student uses their own key. They can save it once, encrypted (`PUT
/api/v1/openai-key`): their requests then run on it, until they delete it or OpenAI
rejects it. Or the browser sends one with each request that calls OpenAI, in the
`X-OpenAI-Key` header: that one comes first, is used for that request only and never
stored. No key is ever logged or returned. The server's `OPENAI_API_KEY` stands in for
a missing one in local development only (`ENVIRONMENT=development`).
"""

import logging
import re
from collections.abc import AsyncIterator
from dataclasses import dataclass
from typing import Annotated

import httpx
from fastapi import Depends, HTTPException, Request, status
from pydantic import SecretStr

from app.auth import CurrentUser, CurrentUserDep
from app.config import Settings
from app.key_encryption import decrypt_key
from app.key_store import KeyStore, KeyStoreDep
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


def sent_key(request: Request) -> str:
    """The key in the request's own header, or blank."""
    key = request.headers.get(KEY_HEADER, "").strip()
    if key and not _KEY.fullmatch(key):
        raise KeyRejectedError
    return key


@dataclass(frozen=True)
class RequestKey:
    settings: Settings  # the app's, with the key this request runs on, or none
    saved: str | None = None  # the student's saved key as stored, if it is that one


async def find_key(request: Request, user: CurrentUser, store: KeyStore) -> RequestKey:
    """The key sent with the request, else the student's saved one, else the server's
    own in local development, else none."""
    settings: Settings = request.app.state.settings
    secret = settings.openai_key_encryption_key
    key, saved = sent_key(request), None
    if not key and secret is not None:
        stored = await store.get(user_id=user.id)
        if stored is not None:
            opened = decrypt_key(secret.get_secret_value(), stored.encrypted_key, user.id)
            if opened is None:
                # The encryption key was changed: as good as none, so the student enters
                # theirs again. Kept, in case the change was a mistake.
                logger.warning("A saved OpenAI key can't be decrypted")
            else:
                key, saved = opened, stored.encrypted_key
    if not key and settings.environment == "development" and settings.openai_api_key:
        key = settings.openai_api_key.get_secret_value().strip()
        if key and not _KEY.fullmatch(key):
            raise KeyRejectedError
    return RequestKey(
        settings.model_copy(update={"openai_api_key": SecretStr(key) if key else None}), saved
    )


async def forget_rejected(store: KeyStore, user: CurrentUser, saved: str) -> None:
    """Deletes a saved key OpenAI rejected, unless the student has replaced it meanwhile.
    If that fails, they are still told it was rejected, and it goes at its next use."""
    try:
        await store.delete(user_id=user.id, encrypted_key=saved)
    except Exception as exc:
        logger.warning("Could not delete a rejected OpenAI key: %s", type(exc).__name__)


async def request_settings(
    request: Request, user: CurrentUserDep, store: KeyStoreDep
) -> AsyncIterator[Settings]:
    """The settings a request to OpenAI runs with. A saved key that OpenAI rejects
    during the request is deleted."""
    key = await find_key(request, user, store)
    try:
        yield key.settings
    except (KeyRejectedError, HTTPException) as exc:
        rejected = isinstance(exc, KeyRejectedError) or exc.status_code == KEY_REJECTED_STATUS
        if rejected and key.saved is not None:
            await forget_rejected(store, user, key.saved)
        raise


RequestSettingsDep = Annotated[Settings, Depends(request_settings)]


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
    def __init__(
        self,
        settings: Settings,
        transport: httpx.AsyncBaseTransport | None = None,
        saved: str | None = None,
    ):
        self.settings = settings
        self.transport = transport
        self.saved = saved  # the student's saved key as stored, if it is the one checked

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


async def get_key_check_client(
    request: Request, user: CurrentUserDep, store: KeyStoreDep
) -> KeyCheckClient | None:
    """None for a key that can't be one: it is rejected without asking OpenAI."""
    try:
        key = await find_key(request, user, store)
    except KeyRejectedError:
        return None
    return KeyCheckClient(key.settings, saved=key.saved)


KeyCheckClientDep = Annotated[KeyCheckClient | None, Depends(get_key_check_client)]
