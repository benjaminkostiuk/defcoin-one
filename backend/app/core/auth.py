"""Who is calling: a script with the API key, or a browser with a session cookie (A-4)."""

import hashlib
import hmac
import secrets
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Literal

from argon2 import PasswordHasher
from argon2.exceptions import VerifyMismatchError
from fastapi import Request, Security
from fastapi.security import APIKeyCookie, HTTPBearer
from sqlalchemy import func, select

from app.core.errors import ApiError
from app.core.settings import Settings
from app.db.models import AuthSession
from app.db.session import database_session

SESSION_COOKIE = "defcoin_session"
SESSION_LIFETIME = timedelta(days=30)
SAFE_METHODS = frozenset({"GET", "HEAD", "OPTIONS"})

# These only describe the two schemes in OpenAPI; `require_auth` reads the request itself.
bearer_scheme = HTTPBearer(auto_error=False)
cookie_scheme = APIKeyCookie(name=SESSION_COOKIE, auto_error=False)

# Argon2id with the library's recommended parameters.
password_hasher = PasswordHasher()

AuthMethod = Literal["session", "api_key"]


@dataclass(frozen=True)
class Identity:
    method: AuthMethod
    # None for the API key, which does not expire.
    expires_at: datetime | None = None
    token_hash: bytes | None = None


def verify_password(password_hash: str, password: str) -> bool:
    try:
        # surrogatepass: JSON can carry a lone surrogate, which strict UTF-8 refuses.
        return password_hasher.verify(password_hash, password.encode("utf-8", "surrogatepass"))
    except VerifyMismatchError:
        return False


def new_token() -> str:
    """A random 256-bit secret, used for session tokens and the API key."""
    return secrets.token_urlsafe(32)


def token_digest(token: str) -> bytes:
    # A plain hash is enough for a random 256-bit value; only passwords need Argon2.
    return hashlib.sha256(token.encode()).digest()


def require_allowed_origin(request: Request) -> None:
    """Block cross-site requests: a browser always names the page that sent a write."""
    settings: Settings = request.app.state.settings
    if request.headers.get("origin") not in settings.allowed_origins:
        raise ApiError(403, "origin_not_allowed", "Requests from this origin are not allowed")


def unauthenticated() -> ApiError:
    return ApiError(401, "unauthenticated", "Log in or send a valid API key")


def api_key_identity(settings: Settings, authorization: str) -> Identity:
    scheme, _, key = authorization.partition(" ")
    if settings.api_key_hash is None or scheme.lower() != "bearer":
        raise unauthenticated()
    expected = bytes.fromhex(settings.api_key_hash.get_secret_value())
    if not hmac.compare_digest(token_digest(key.strip()), expected):
        raise unauthenticated()
    return Identity(method="api_key")


def session_identity(request: Request) -> Identity:
    token = request.cookies.get(SESSION_COOKIE)
    if not token:
        raise unauthenticated()
    digest = token_digest(token)
    with database_session(request.app.state.session_factory) as db:
        expires_at = db.scalar(
            select(AuthSession.expires_at).where(
                AuthSession.token_hash == digest, AuthSession.expires_at > func.now()
            )
        )
    if expires_at is None:
        raise unauthenticated()
    return Identity(method="session", expires_at=expires_at.astimezone(UTC), token_hash=digest)


def require_auth(
    request: Request,
    _bearer: object = Security(bearer_scheme),
    _cookie: object = Security(cookie_scheme),
) -> Identity:
    # An Authorization header means a script. A bad key never falls back to the cookie.
    authorization = request.headers.get("authorization")
    if authorization is not None:
        # No origin check: a browser does not attach this header by itself.
        return api_key_identity(request.app.state.settings, authorization)
    identity = session_identity(request)
    if request.method not in SAFE_METHODS:
        require_allowed_origin(request)
    return identity
