from functools import lru_cache
from typing import Annotated, Literal

from pydantic import SecretStr, field_validator
from pydantic_settings import BaseSettings, NoDecode, SettingsConfigDict


class Settings(BaseSettings):
    """Backend settings, read from environment variables or backend/.env."""

    model_config = SettingsConfigDict(env_file=".env", extra="ignore")

    environment: Literal["development", "test", "production"] = "development"
    frontend_origin: str = "http://localhost:3000"

    # Supabase project URL, e.g. https://<ref>.supabase.co (local: http://127.0.0.1:54321)
    supabase_url: str = "http://127.0.0.1:54321"
    # Postgres connection for the backend (privileged; bypasses RLS). Local CLI default shown.
    database_url: str = "postgresql+asyncpg://postgres:postgres@127.0.0.1:54322/postgres"
    supabase_jwt_audience: str = "authenticated"
    # Comma-separated in the environment: ALLOWED_EMAIL_DOMAINS=mail.utoronto.ca,utoronto.ca
    allowed_email_domains: Annotated[list[str], NoDecode] = ["mail.utoronto.ca", "utoronto.ca"]

    # OpenAI: the API key stays on the server; browsers get short-lived client secrets.
    openai_api_key: SecretStr | None = None
    openai_base_url: str = "https://api.openai.com/v1"
    realtime_model: str = "gpt-realtime-2.1"
    realtime_voice: str = "marin"
    realtime_secret_ttl_seconds: int = 600
    scoring_model: str = "gpt-5.5"

    @field_validator("allowed_email_domains", mode="before")
    @classmethod
    def split_domains(cls, value: object) -> object:
        if isinstance(value, str):
            return [part.strip().lower() for part in value.split(",") if part.strip()]
        return value


@lru_cache
def get_settings() -> Settings:
    return Settings()
