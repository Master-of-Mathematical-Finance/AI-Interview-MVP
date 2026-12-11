import pytest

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
