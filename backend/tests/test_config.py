import base64

import pytest
from pydantic import ValidationError

from app.config import Settings


def test_settings_read_from_environment(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("FRONTEND_ORIGIN", "https://superday.example")
    monkeypatch.setenv("ENVIRONMENT", "production")

    settings = Settings(_env_file=None)

    assert settings.frontend_origin == "https://superday.example"
    assert settings.environment == "production"


def test_settings_defaults_to_local_frontend(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("FRONTEND_ORIGIN", raising=False)

    settings = Settings(_env_file=None)

    assert settings.frontend_origin == "http://localhost:3000"


def test_env_example_lists_every_setting() -> None:
    from pathlib import Path

    example = (Path(__file__).parent.parent / ".env.example").read_text()
    names = {line.split("=", 1)[0] for line in example.splitlines() if "=" in line}

    assert {field.upper() for field in Settings.model_fields} <= names


def test_allowed_email_domains_parse_from_comma_list(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("ALLOWED_EMAIL_DOMAINS", " Mail.UToronto.ca , utoronto.ca ,")

    settings = Settings(_env_file=None)

    assert settings.allowed_email_domains == ["mail.utoronto.ca", "utoronto.ca"]


@pytest.mark.parametrize("value", ["", "   "])
def test_blank_openai_key_counts_as_not_set(monkeypatch: pytest.MonkeyPatch, value: str) -> None:
    monkeypatch.setenv("OPENAI_API_KEY", value)

    settings = Settings(_env_file=None)

    assert settings.openai_api_key is None


@pytest.mark.parametrize(
    ("given", "expected"),
    [
        (
            "postgresql://postgres.abc:pw@aws-0-ca-central-1.pooler.supabase.com:5432/postgres",
            "postgresql+asyncpg://postgres.abc:pw@aws-0-ca-central-1.pooler.supabase.com:5432/postgres",
        ),
        (
            "postgres://postgres:pw@db.abc.supabase.co:5432/postgres",
            "postgresql+asyncpg://postgres:pw@db.abc.supabase.co:5432/postgres",
        ),
        (
            "postgresql+asyncpg://postgres:postgres@127.0.0.1:54322/postgres",
            "postgresql+asyncpg://postgres:postgres@127.0.0.1:54322/postgres",
        ),
    ],
)
def test_dashboard_connection_strings_use_asyncpg(
    monkeypatch: pytest.MonkeyPatch, given: str, expected: str
) -> None:
    monkeypatch.setenv("DATABASE_URL", given)

    assert Settings(_env_file=None).database_url == expected


def test_sslmode_becomes_asyncpg_ssl_and_keeps_other_params(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv(
        "DATABASE_URL",
        "postgresql://postgres:p%40ss@db.abc.supabase.co:5432/postgres?sslmode=require&application_name=superday",
    )

    assert Settings(_env_file=None).database_url == (
        "postgresql+asyncpg://postgres:p%40ss@db.abc.supabase.co:5432/postgres"
        "?ssl=require&application_name=superday"
    )


def test_engine_fits_the_supabase_poolers() -> None:
    from app.db import create_engine

    engine = create_engine(Settings(_env_file=None))

    assert engine.pool.size() == 3
    assert engine.pool._max_overflow == 2
    assert engine.pool._recycle == 300
    assert engine.pool._pre_ping is True


def test_engine_is_disposed_on_shutdown(monkeypatch: pytest.MonkeyPatch) -> None:
    from fastapi.testclient import TestClient
    from sqlalchemy.ext.asyncio import AsyncEngine

    from app.main import create_app

    disposed: list[bool] = []
    original = AsyncEngine.dispose

    async def dispose(self: AsyncEngine, *args: object, **kwargs: object) -> None:
        disposed.append(True)
        await original(self, *args, **kwargs)

    monkeypatch.setattr(AsyncEngine, "dispose", dispose)
    app = create_app(Settings(_env_file=None, environment="test"))

    with TestClient(app):
        assert disposed == []

    assert disposed == [True]


def test_realtime_voice_interviewer_defaults() -> None:
    settings = Settings(environment="test")
    assert settings.realtime_model == "gpt-realtime-2.1"
    assert settings.realtime_mini_model == "gpt-realtime-2.1-mini"
    assert settings.realtime_transcription_model == "gpt-live-transcribe"
    assert settings.realtime_reasoning_effort == "low"


def test_a_blank_reasoning_effort_turns_reasoning_off() -> None:
    assert (
        Settings(environment="test", realtime_reasoning_effort=" ").realtime_reasoning_effort
        is None
    )


def test_allowed_email_domains_default_to_any_email(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("ALLOWED_EMAIL_DOMAINS", raising=False)

    assert Settings(_env_file=None).allowed_email_domains == []


def test_blank_allowed_email_domains_means_any_email(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("ALLOWED_EMAIL_DOMAINS", "")

    assert Settings(_env_file=None).allowed_email_domains == []


def test_the_encryption_key_is_32_bytes_and_never_shown(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("OPENAI_KEY_ENCRYPTION_KEY", " ")
    assert Settings(_env_file=None).openai_key_encryption_key is None

    good = base64.b64encode(bytes(range(32))).decode()
    monkeypatch.setenv("OPENAI_KEY_ENCRYPTION_KEY", good)
    settings = Settings(_env_file=None)
    assert settings.openai_key_encryption_key.get_secret_value() == good
    assert good not in repr(settings)

    for bad in ("not base64, but secret", base64.b64encode(b"too short").decode()):
        monkeypatch.setenv("OPENAI_KEY_ENCRYPTION_KEY", bad)
        with pytest.raises(ValidationError) as refused:
            Settings(_env_file=None)
        assert "openssl rand -base64 32" in str(refused.value) and bad not in str(refused.value)
