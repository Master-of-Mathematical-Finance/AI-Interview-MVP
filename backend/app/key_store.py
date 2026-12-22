"""Data access for the OpenAI keys students save. It only ever sees them encrypted."""

import uuid
from dataclasses import dataclass
from datetime import datetime
from typing import Annotated, Protocol

from fastapi import Depends
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from app.db import get_db


@dataclass(frozen=True)
class StoredKey:
    encrypted_key: str
    last_four: str
    saved_at: datetime


class KeyStore(Protocol):
    async def get(self, *, user_id: uuid.UUID) -> StoredKey | None: ...

    async def save(self, *, user_id: uuid.UUID, encrypted_key: str, last_four: str) -> StoredKey:
        """Replaces the student's saved key, if any."""
        ...

    async def delete(self, *, user_id: uuid.UUID, encrypted_key: str | None = None) -> None:
        """Deletes the student's saved key: only if it is still `encrypted_key`, when given."""
        ...


class SqlKeyStore:
    """Each call ends its transaction: OpenAI, which is slow, is asked next."""

    def __init__(self, db: AsyncSession) -> None:
        self.db = db

    async def get(self, *, user_id: uuid.UUID) -> StoredKey | None:
        rows = await self.db.execute(
            text("""
                select encrypted_key, last_four, saved_at from public.openai_keys
                where user_id = :user_id
                """),
            {"user_id": user_id},
        )
        row = rows.mappings().one_or_none()
        await self.db.commit()
        return StoredKey(**row) if row else None

    async def save(self, *, user_id: uuid.UUID, encrypted_key: str, last_four: str) -> StoredKey:
        rows = await self.db.execute(
            text("""
                insert into public.openai_keys (user_id, encrypted_key, last_four)
                values (:user_id, :encrypted_key, :last_four)
                on conflict (user_id) do update set
                  encrypted_key = excluded.encrypted_key,
                  last_four = excluded.last_four,
                  saved_at = excluded.saved_at
                returning encrypted_key, last_four, saved_at
                """),
            {"user_id": user_id, "encrypted_key": encrypted_key, "last_four": last_four},
        )
        row = rows.mappings().one()
        await self.db.commit()
        return StoredKey(**row)

    async def delete(self, *, user_id: uuid.UUID, encrypted_key: str | None = None) -> None:
        only = "" if encrypted_key is None else " and encrypted_key = :encrypted_key"
        await self.db.execute(
            text(f"delete from public.openai_keys where user_id = :user_id{only}"),
            {"user_id": user_id} | ({"encrypted_key": encrypted_key} if only else {}),
        )
        await self.db.commit()


def get_key_store(db: Annotated[AsyncSession, Depends(get_db)]) -> KeyStore:
    return SqlKeyStore(db)


KeyStoreDep = Annotated[KeyStore, Depends(get_key_store)]
