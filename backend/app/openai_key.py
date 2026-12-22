"""Whose OpenAI key a request runs on, and whether OpenAI accepts it.

Each student uses their own key. They can save it once, encrypted (`PUT
/api/v1/openai-key`): their requests then run on it, until they delete it or OpenAI
rejects it. Or the browser sends one with each request that calls OpenAI, in the
`X-OpenAI-Key` header: that one comes first, is used for that request only and never
stored. No key is ever logged or returned. The server's `OPENAI_API_KEY` stands in for
a missing one in local development only (`ENVIRONMENT=development`).
"""

import hashlib
import logging
import re
from collections.abc import AsyncIterator
from typing import Annotated

import httpx
from fastapi import Depends, HTTPException, Request, status
from pydantic import SecretStr

from app.auth import CurrentUser, CurrentUserDep
from app.config import Settings
from app.key_encryption import decrypt_key
from app.key_store import KeyStore, KeyStoreDep, StoredKey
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


def open_saved(settings: Settings, stored: StoredKey, user: CurrentUser) -> str | None:
    """The student's saved key, or None if this server can't open it."""
    secret = settings.openai_key_encryption_key
    if secret is None:
        return None
    return decrypt_key(secret.get_secret_value(), stored.encrypted_key, user.id)


async def find_key(request: Request, user: CurrentUser, store: KeyStore) -> Settings:
    """The app's settings with the key this request runs on: the one sent with it, else
    the student's saved one, else the server's own in local development, else none."""
    settings: Settings = request.app.state.settings
    key = sent_key(request)
    if not key and settings.openai_key_encryption_key is not None:
        stored = await store.get(user_id=user.id)
        if stored is not None:
            opened = open_saved(settings, stored, user)
            if opened is None:
                # The encryption key was changed: as good as none, so the student enters
                # theirs again. Kept, in case the change was a mistake.
                logger.warning("A saved OpenAI key can't be decrypted")
            elif is_rejected(request, user, opened):
                await forget_rejected(request, user, store, opened)  # couldn't be, last time
            else:
                key = opened
    if not key and settings.environment == "development" and settings.openai_api_key:
        key = settings.openai_api_key.get_secret_value().strip()
        if key and not _KEY.fullmatch(key):
            raise KeyRejectedError
    return settings.model_copy(update={"openai_api_key": SecretStr(key) if key else None})


def key_mark(user: CurrentUser, key: str) -> tuple[str, bytes]:
    """Stands for one student's key in `rejected_keys`. Two students can have the same one."""
    return user.id, hashlib.sha256(key.encode()).digest()


def is_rejected(request: Request, user: CurrentUser, key: str) -> bool:
    """Whether OpenAI rejected the student's saved key and it couldn't be deleted yet."""
    return key_mark(user, key) in request.app.state.rejected_keys


async def forget_rejected(
    request: Request, user: CurrentUser, store: KeyStore, rejected: str
) -> None:
    """Deletes the student's saved key if it is the one OpenAI rejected, however it was
    sent. If that fails, they are still told it was rejected, and this server doesn't use
    it again: it is deleted at its next use. That is kept in memory, as the database is
    what failed: after a restart, OpenAI rejects it once more and it is deleted then."""
    pending: set[tuple[str, bytes]] = request.app.state.rejected_keys
    try:
        stored = await store.get(user_id=user.id)
        if stored and open_saved(request.app.state.settings, stored, user) == rejected:
            await store.delete(user_id=user.id, encrypted_key=stored.encrypted_key)
        pending.discard(key_mark(user, rejected))
    except Exception as exc:
        pending.add(key_mark(user, rejected))
        logger.warning("Could not delete a rejected OpenAI key: %s", type(exc).__name__)


async def request_settings(
    request: Request, user: CurrentUserDep, store: KeyStoreDep
) -> AsyncIterator[Settings]:
    """The settings a request to OpenAI runs with. A saved key that OpenAI rejects
    during the request is deleted."""
    settings = await find_key(request, user, store)
    try:
        yield settings
    except (KeyRejectedError, HTTPException) as exc:
        rejected = isinstance(exc, KeyRejectedError) or exc.status_code == KEY_REJECTED_STATUS
        if rejected and settings.openai_api_key is not None:
            await forget_rejected(request, user, store, settings.openai_api_key.get_secret_value())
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


async def get_key_check_client(
    request: Request, user: CurrentUserDep, store: KeyStoreDep
) -> KeyCheckClient | None:
    """None for a key that can't be one: it is rejected without asking OpenAI."""
    try:
        return KeyCheckClient(await find_key(request, user, store))
    except KeyRejectedError:
        return None


KeyCheckClientDep = Annotated[KeyCheckClient | None, Depends(get_key_check_client)]
