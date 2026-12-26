import base64
import binascii
from functools import lru_cache
from typing import Annotated, Literal
from urllib.parse import parse_qsl, urlencode, urlsplit, urlunsplit

from pydantic import Field, SecretStr, field_validator
from pydantic_settings import BaseSettings, NoDecode, SettingsConfigDict


def to_asyncpg_url(url: str) -> str:
    """Accept the Postgres connection string as the Supabase dashboard shows it.

    The dashboard gives ``postgresql://...``; SQLAlchemy needs the asyncpg driver
    named in the scheme, and asyncpg spells libpq's ``sslmode`` as ``ssl``.
    """
    parts = urlsplit(url)
    if parts.scheme not in ("postgres", "postgresql", "postgresql+asyncpg"):
        return url
    query = [
        ("ssl" if key == "sslmode" else key, value)
        for key, value in parse_qsl(parts.query, keep_blank_values=True)
    ]
    return urlunsplit(
        ("postgresql+asyncpg", parts.netloc, parts.path, urlencode(query), parts.fragment)
    )


class Settings(BaseSettings):
    """Backend settings, read from environment variables or backend/.env."""

    model_config = SettingsConfigDict(env_file=".env", extra="ignore", hide_input_in_errors=True)

    environment: Literal["development", "test", "production"] = "development"
    frontend_origin: str = "http://localhost:3000"

    # Supabase project URL, e.g. https://<ref>.supabase.co (local: http://127.0.0.1:54321)
    supabase_url: str = "http://127.0.0.1:54321"
    # Postgres connection for the backend (privileged; bypasses RLS). Local CLI default shown.
    database_url: str = "postgresql+asyncpg://postgres:postgres@127.0.0.1:54322/postgres"
    supabase_jwt_audience: str = "authenticated"
    # Comma-separated in the environment, e.g. ALLOWED_EMAIL_DOMAINS=mail.utoronto.ca,utoronto.ca.
    # Empty (the default) accepts any signed-in email address.
    allowed_email_domains: Annotated[list[str], NoDecode] = []

    # OpenAI: students send their own key with each request (app/openai_key.py). This
    # one stands in when they send none, in development only; it never reaches browsers.
    openai_api_key: SecretStr | None = None
    # Encrypts the keys students save (app/key_encryption.py): 32 random bytes in base64.
    # Without it no key can be saved, and each is sent with every request instead.
    openai_key_encryption_key: SecretStr | None = None
    openai_base_url: str = "https://api.openai.com/v1"
    scoring_model: str = "gpt-5.5"
    # Reads each question aloud in the turn-based mock interview.
    tts_model: str = "gpt-4o-mini-tts"
    # The live voice interviewer (OpenAI Realtime voice agent). The browser sends its
    # WebRTC offer here and this server opens the call; the key stays here.
    realtime_model: str = "gpt-realtime-2.1"
    # The cheaper one a student can choose instead.
    realtime_mini_model: str = "gpt-realtime-2.1-mini"
    realtime_transcription_model: str = "gpt-live-transcribe"
    # For reasoning-capable realtime models; blank turns it off for models without reasoning.
    realtime_reasoning_effort: Literal["minimal", "low", "medium", "high", "xhigh"] | None = "low"
    # Each call can run, billed, for up to an hour: cap how many start per hour.
    realtime_calls_per_session_hour: int = Field(6, ge=1)
    realtime_calls_per_user_hour: int = Field(20, ge=1)
    # Requests forwarded to OpenAI per student per hour, refused ones included (#91).
    realtime_attempts_per_user_hour: int = Field(40, ge=1)
    # Hints written by OpenAI per student per hour, failed ones included.
    hints_per_user_hour: int = Field(20, ge=1)
    # Questions a student can add to the shared bank in 24 hours.
    submissions_per_user_day: int = Field(10, ge=1)

    @field_validator("database_url")
    @classmethod
    def use_asyncpg(cls, value: str) -> str:
        return to_asyncpg_url(value)

    @field_validator("openai_api_key", "openai_key_encryption_key", mode="before")
    @classmethod
    def blank_key_is_unset(cls, value: object) -> object:
        # A fresh copy of .env.example has "OPENAI_API_KEY=" with nothing after it.
        if isinstance(value, str) and not value.strip():
            return None
        return value

    @field_validator("openai_key_encryption_key")
    @classmethod
    def is_an_aes_256_key(cls, value: SecretStr | None) -> SecretStr | None:
        if value is not None:
            try:
                size = len(base64.b64decode(value.get_secret_value(), validate=True))
            except binascii.Error:
                size = 0
            if size != 32:
                raise ValueError("must be 32 bytes in base64: openssl rand -base64 32")
        return value

    @field_validator("realtime_reasoning_effort", mode="before")
    @classmethod
    def blank_effort_is_unset(cls, value: object) -> object:
        if isinstance(value, str) and not value.strip():
            return None
        return value

    @field_validator("allowed_email_domains", mode="before")
    @classmethod
    def split_domains(cls, value: object) -> object:
        if isinstance(value, str):
            return [part.strip().lower() for part in value.split(",") if part.strip()]
        return value


@lru_cache
def get_settings() -> Settings:
    return Settings()
