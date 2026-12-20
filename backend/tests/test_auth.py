import time
import uuid
from collections.abc import Callable
from typing import Any

import jwt
import pytest
from cryptography.hazmat.primitives.asymmetric import ec
from fastapi.testclient import TestClient

from app.auth import get_signing_key_resolver
from app.config import Settings
from app.main import create_app
from app.repository import get_repository
from tests.fakes import FakeRepository

SUPABASE_URL = "https://project.supabase.test"
ISSUER = f"{SUPABASE_URL}/auth/v1"
USER_ID = uuid.UUID("aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa")

signing_key = ec.generate_private_key(ec.SECP256R1())
other_key = ec.generate_private_key(ec.SECP256R1())


def make_token(
    *,
    key: ec.EllipticCurvePrivateKey = signing_key,
    email: str = "alice@mail.utoronto.ca",
    **overrides: Any,
) -> str:
    now = int(time.time())
    claims = {
        "sub": str(USER_ID),
        "email": email,
        "aud": "authenticated",
        "iss": ISSUER,
        "role": "authenticated",
        "iat": now,
        "exp": now + 3600,
    }
    claims.update(overrides)
    return jwt.encode(claims, key, algorithm="ES256", headers={"kid": "test-key"})


@pytest.fixture
def auth_client() -> TestClient:
    settings = Settings(
        environment="test",
        supabase_url=SUPABASE_URL,
        allowed_email_domains=["mail.utoronto.ca", "utoronto.ca"],
    )
    app = create_app(settings)
    resolver: Callable[[str], Any] = lambda _token: signing_key.public_key()  # noqa: E731
    app.dependency_overrides[get_signing_key_resolver] = lambda: resolver
    repo = FakeRepository()
    app.dependency_overrides[get_repository] = lambda: repo
    return TestClient(app)


def bearer(token: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}"}


def test_valid_token_returns_user(auth_client: TestClient) -> None:
    response = auth_client.get("/api/v1/me", headers=bearer(make_token()))

    assert response.status_code == 200
    assert response.json() == {
        "id": str(USER_ID),
        "email": "alice@mail.utoronto.ca",
        "display_name": None,
        "cohort": None,
    }


def test_missing_token_is_401(auth_client: TestClient) -> None:
    response = auth_client.get("/api/v1/me")

    assert response.status_code == 401
    assert response.headers["www-authenticate"] == "Bearer"


def test_expired_token_is_401(auth_client: TestClient) -> None:
    past = int(time.time()) - 7200
    token = make_token(iat=past, exp=past + 60)

    assert auth_client.get("/api/v1/me", headers=bearer(token)).status_code == 401


def test_token_signed_by_another_key_is_401(auth_client: TestClient) -> None:
    token = make_token(key=other_key)

    assert auth_client.get("/api/v1/me", headers=bearer(token)).status_code == 401


def test_tampered_token_is_401(auth_client: TestClient) -> None:
    header, payload, signature = make_token().split(".")
    forged_payload = jwt.utils.base64url_encode(
        b'{"sub":"bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb","email":"bob@mail.utoronto.ca"}'
    ).decode()
    token = f"{header}.{forged_payload}.{signature}"

    assert auth_client.get("/api/v1/me", headers=bearer(token)).status_code == 401


@pytest.mark.parametrize(
    "overrides",
    [
        {"aud": "anon"},
        {"iss": "https://evil.example/auth/v1"},
        {"sub": "not-a-uuid"},
    ],
)
def test_wrong_audience_issuer_or_subject_is_401(
    auth_client: TestClient, overrides: dict[str, str]
) -> None:
    token = make_token(**overrides)

    assert auth_client.get("/api/v1/me", headers=bearer(token)).status_code == 401


def test_hs256_token_is_rejected(auth_client: TestClient) -> None:
    now = int(time.time())
    token = jwt.encode(
        {"sub": str(USER_ID), "aud": "authenticated", "iss": ISSUER, "exp": now + 60},
        "shared-secret-that-is-long-enough-for-hs256",
        algorithm="HS256",
    )

    assert auth_client.get("/api/v1/me", headers=bearer(token)).status_code == 401


@pytest.mark.parametrize(
    "email",
    ["alice@gmail.com", "alice@evilutoronto.ca", "alice@utoronto.ca.evil.com", None],
)
def test_non_uoft_email_is_403(auth_client: TestClient, email: str | None) -> None:
    token = make_token(email=email)

    assert auth_client.get("/api/v1/me", headers=bearer(token)).status_code == 403


def test_uoft_domain_match_is_case_insensitive(auth_client: TestClient) -> None:
    token = make_token(email="Alice@UTORONTO.CA")

    response = auth_client.get("/api/v1/me", headers=bearer(token))

    assert response.status_code == 200
    assert response.json()["email"] == "alice@utoronto.ca"


def test_default_resolver_uses_project_jwks_url() -> None:
    from app.auth import jwks_url

    assert jwks_url(SUPABASE_URL + "/") == f"{ISSUER}/.well-known/jwks.json"


def test_small_clock_skew_is_tolerated(auth_client: TestClient) -> None:
    # Issued 10 s "in the future" by an auth server whose clock runs ahead.
    now = int(time.time())
    token = make_token(iat=now + 10, nbf=now + 10)

    assert auth_client.get("/api/v1/me", headers=bearer(token)).status_code == 200


def test_anonymous_user_is_403(auth_client: TestClient) -> None:
    token = make_token(is_anonymous=True)

    assert auth_client.get("/api/v1/me", headers=bearer(token)).status_code == 403


def test_token_without_authenticated_role_is_401(auth_client: TestClient) -> None:
    token = make_token(role="anon")

    assert auth_client.get("/api/v1/me", headers=bearer(token)).status_code == 401


@pytest.fixture(params=["unset", "blank"])
def open_client(request: pytest.FixtureRequest, monkeypatch: pytest.MonkeyPatch) -> TestClient:
    """No ALLOWED_EMAIL_DOMAINS configured (unset or blank): any signed-in email is accepted."""
    if request.param == "unset":
        monkeypatch.delenv("ALLOWED_EMAIL_DOMAINS", raising=False)
    else:
        monkeypatch.setenv("ALLOWED_EMAIL_DOMAINS", "")
    settings = Settings(_env_file=None, environment="test", supabase_url=SUPABASE_URL)
    assert settings.allowed_email_domains == []
    app = create_app(settings)
    resolver: Callable[[str], Any] = lambda _token: signing_key.public_key()  # noqa: E731
    app.dependency_overrides[get_signing_key_resolver] = lambda: resolver
    repo = FakeRepository()
    app.dependency_overrides[get_repository] = lambda: repo
    return TestClient(app)


@pytest.mark.parametrize("email", ["Alice@Gmail.com", "bob@utoronto.ca", "c@example.org"])
def test_any_email_is_accepted_when_no_domains_are_configured(
    open_client: TestClient, email: str
) -> None:
    response = open_client.get("/api/v1/me", headers=bearer(make_token(email=email)))

    assert response.status_code == 200
    assert response.json()["email"] == email.lower()


@pytest.mark.parametrize(
    "email",
    [
        None,
        "",
        "no-at-sign",
        "@example.org",
        "alice@",
        " @example.org",
        "alice@ ",
        "alice@@example.org",
        "a@b@example.org",
        "al ice@example.org",
        "alice@localhost",
        "alice@example..org",
        "alice@.example.org",
        "alice@example.org.",
    ],
)
def test_a_missing_or_malformed_email_is_403_without_domains(
    open_client: TestClient, email: str | None
) -> None:
    response = open_client.get("/api/v1/me", headers=bearer(make_token(email=email)))

    assert response.status_code == 403
    assert response.json()["detail"] == "Sign in with an email address"


def test_anonymous_user_is_403_without_domains(open_client: TestClient) -> None:
    response = open_client.get("/api/v1/me", headers=bearer(make_token(is_anonymous=True)))

    assert response.status_code == 403
    assert response.json()["detail"] == "Sign in with your email address"


@pytest.mark.parametrize(
    "email",
    [
        '"alice@desk"@example.org',
        '"alice smith"@example.org',
        '"al\\"ice"@example.org',
        '"a\\\\b"@example.org',
    ],
)
def test_a_quoted_local_part_is_accepted(open_client: TestClient, email: str) -> None:
    response = open_client.get("/api/v1/me", headers=bearer(make_token(email=email)))

    assert response.status_code == 200
    assert response.json()["email"] == email.lower()


@pytest.mark.parametrize(
    "email",
    [
        '""@example.org',
        '"alice@example.org',
        '"alice"bob@example.org',
        '"alice"@@example.org',
        '"alice"@',
        '"al"ice"@example.org',
        '"alice\\"@example.org',
        '"al\tice"@example.org',
        '"al\nice"@example.org',
        'alice"@desk"@example.org',
    ],
)
def test_a_malformed_quoted_local_part_is_403(open_client: TestClient, email: str) -> None:
    response = open_client.get("/api/v1/me", headers=bearer(make_token(email=email)))

    assert response.status_code == 403
    assert response.json()["detail"] == "Sign in with an email address"


def test_the_domain_is_read_after_the_quoted_local_part(auth_client: TestClient) -> None:
    allowed = make_token(email='"alice@gmail.com"@utoronto.ca')
    refused = make_token(email='"alice@utoronto.ca"@gmail.com')

    assert auth_client.get("/api/v1/me", headers=bearer(allowed)).status_code == 200
    assert auth_client.get("/api/v1/me", headers=bearer(refused)).status_code == 403


def test_an_extra_at_sign_cannot_slip_past_the_allow_list(auth_client: TestClient) -> None:
    token = make_token(email="alice@@utoronto.ca")

    assert auth_client.get("/api/v1/me", headers=bearer(token)).status_code == 403


def test_configured_domains_are_named_in_the_refusal(auth_client: TestClient) -> None:
    response = auth_client.get("/api/v1/me", headers=bearer(make_token(email="a@gmail.com")))

    assert response.status_code == 403
    assert "mail.utoronto.ca" in response.json()["detail"]
