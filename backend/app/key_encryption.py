"""Encrypts the OpenAI keys students save, so a copy of the database alone doesn't
reveal them: AES-256-GCM under `OPENAI_KEY_ENCRYPTION_KEY`, which only this server has.

Each is bound to its student, so one moved to another student's row doesn't open.
"""

import base64
import os
import uuid

from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

VERSION = "v1:"
NONCE_BYTES = 12


def encrypt_key(secret: str, key: str, user_id: uuid.UUID) -> str:
    nonce = os.urandom(NONCE_BYTES)
    sealed = AESGCM(base64.b64decode(secret)).encrypt(nonce, key.encode(), user_id.bytes)
    return VERSION + base64.b64encode(nonce + sealed).decode()


def decrypt_key(secret: str, encrypted: str, user_id: uuid.UUID) -> str | None:
    """None if it can't be opened: encrypted under another secret, or for another student."""
    sealed = base64.b64decode(encrypted.removeprefix(VERSION))
    try:
        key = AESGCM(base64.b64decode(secret)).decrypt(
            sealed[:NONCE_BYTES], sealed[NONCE_BYTES:], user_id.bytes
        )
    except InvalidTag:
        return None
    return key.decode()
