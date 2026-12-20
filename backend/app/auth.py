"""Authentication: verify Supabase access tokens on every API request.

The browser signs in with Supabase Auth and sends its access token as
`Authorization: Bearer <jwt>`. We verify the signature against the project's
public signing keys (JWKS), then check expiry, audience, issuer and that the
email belongs to an allowed UofT domain. The backend never trusts a user id
sent any other way.
"""

import re
import uuid
from collections.abc import Callable
from dataclasses import dataclass
from functools import lru_cache
from typing import Annotated, Any

import jwt
from fastapi import Depends, HTTPException, Request, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer

from app.config import Settings

# Supabase signs with asymmetric keys; never accept shared-secret (HS*) tokens here.
ALLOWED_ALGORITHMS = ["ES256", "RS256", "EdDSA"]
# Tolerate small clock differences between Supabase Auth and this server.
CLOCK_SKEW_SECONDS = 30

SigningKeyResolver = Callable[[str], Any]

bearer_scheme = HTTPBearer(auto_error=False)


@dataclass(frozen=True)
class CurrentUser:
    id: uuid.UUID
    email: str


def jwks_url(supabase_url: str) -> str:
    return f"{supabase_url.rstrip('/')}/auth/v1/.well-known/jwks.json"


def get_app_settings(request: Request) -> Settings:
    return request.app.state.settings


@lru_cache(maxsize=4)
def _jwk_client(url: str) -> jwt.PyJWKClient:
    # PyJWKClient caches keys and refetches when it sees an unknown key id.
    return jwt.PyJWKClient(url, cache_keys=True, lifespan=3600)


def get_signing_key_resolver(
    settings: Annotated[Settings, Depends(get_app_settings)],
) -> SigningKeyResolver:
    client = _jwk_client(jwks_url(settings.supabase_url))
    return lambda token: client.get_signing_key_from_jwt(token).key


def _unauthorized(detail: str) -> HTTPException:
    return HTTPException(
        status_code=status.HTTP_401_UNAUTHORIZED,
        detail=detail,
        headers={"WWW-Authenticate": "Bearer"},
    )


# The domain: two or more nonempty dot-separated labels, with no whitespace or "@".
_DOMAIN = re.compile(r"[^\s@.]+(?:\.[^\s@.]+)+")
# An unquoted local part: no whitespace and no "@".
_UNQUOTED_LOCAL = re.compile(r"[^\s@]+")
# A quoted local part (RFC 5322), such as "alice@desk": any character but whitespace,
# '"' and '\', plus plain spaces and backslash-escaped characters. It may contain "@".
_QUOTED_LOCAL = re.compile(r'"(?:[^\s"\\]| |\\[^\t\r\n])+"')


def _email_domain(email: str) -> str | None:
    """The domain of a well-formed address, read after the last unquoted "@", or None."""
    if email.startswith('"'):
        quoted = _QUOTED_LOCAL.match(email)
        if quoted is None or email[quoted.end() : quoted.end() + 1] != "@":
            return None
        domain = email[quoted.end() + 1 :]
    else:
        local, at, domain = email.partition("@")
        if not at or not _UNQUOTED_LOCAL.fullmatch(local):
            return None
    return domain if _DOMAIN.fullmatch(domain) else None


def email_domain_allowed(email: str, allowed_domains: list[str]) -> bool:
    """True when the address is well formed and, if domains are configured, its domain is one
    of them. An empty list accepts any domain. A quoted local part may contain "@"; any other
    extra "@" makes the address malformed."""
    domain = _email_domain(email)
    if domain is None:
        return False
    return not allowed_domains or domain.lower() in {d.lower() for d in allowed_domains}


def current_user(
    credentials: Annotated[HTTPAuthorizationCredentials | None, Depends(bearer_scheme)],
    settings: Annotated[Settings, Depends(get_app_settings)],
    resolve_key: Annotated[SigningKeyResolver, Depends(get_signing_key_resolver)],
) -> CurrentUser:
    if credentials is None:
        raise _unauthorized("Not authenticated")

    token = credentials.credentials
    try:
        key = resolve_key(token)
        claims = jwt.decode(
            token,
            key,
            algorithms=ALLOWED_ALGORITHMS,
            audience=settings.supabase_jwt_audience,
            issuer=f"{settings.supabase_url.rstrip('/')}/auth/v1",
            options={"require": ["exp", "sub", "aud", "iss"]},
            leeway=CLOCK_SKEW_SECONDS,
        )
        user_id = uuid.UUID(claims["sub"])
    except (jwt.PyJWTError, ValueError, KeyError) as exc:
        raise _unauthorized("Invalid or expired token") from exc

    if claims.get("role") != "authenticated":
        raise _unauthorized("Invalid or expired token")
    if claims.get("is_anonymous") is True:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Sign in with your email address",
        )

    email = claims.get("email")
    if not isinstance(email, str) or not email_domain_allowed(
        email, settings.allowed_email_domains
    ):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail=(
                "Superday is only available to accounts on these email domains: "
                + ", ".join(settings.allowed_email_domains)
                if settings.allowed_email_domains
                else "Sign in with an email address"
            ),
        )

    return CurrentUser(id=user_id, email=email.lower())


CurrentUserDep = Annotated[CurrentUser, Depends(current_user)]
