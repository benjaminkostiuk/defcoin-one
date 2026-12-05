"""Login, logout and session state (A-1 to A-4)."""

import math
from datetime import UTC, datetime, timedelta
from ipaddress import IPv4Address, IPv6Address, ip_address
from typing import Annotated

from fastapi import APIRouter, Depends, Request, Response
from sqlalchemy import ColumnElement, delete, func, select
from sqlalchemy.orm import Session

from app.api.schemas import LoginRequest, SessionResponse
from app.core.auth import (
    SESSION_COOKIE,
    SESSION_LIFETIME,
    Identity,
    new_token,
    require_allowed_origin,
    require_auth,
    token_digest,
    verify_password,
)
from app.core.errors import ApiError, error_responses
from app.core.settings import Settings
from app.db.models import AuthSession, LoginAttempt
from app.db.session import database_session

public_router = APIRouter(prefix="/auth", tags=["auth"])
router = APIRouter(prefix="/auth", tags=["auth"])

RATE_WINDOW = timedelta(minutes=15)
MAX_FAILURES_PER_IP = 5
# Also covers callers who spoof their address.
MAX_FAILURES_OVERALL = 20

COOKIE_PATH = "/"

ClientIp = IPv4Address | IPv6Address | None


def client_ip(request: Request) -> ClientIp:
    """The caller's address: the first X-Forwarded-For entry, else the socket's."""
    forwarded = request.headers.get("x-forwarded-for", "").split(",")[0].strip()
    socket = request.client.host if request.client else ""
    for candidate in (forwarded, socket):
        # "%" starts an IPv6 zone, which Postgres inet rejects.
        if "%" in candidate:
            continue
        try:
            return ip_address(candidate)
        except ValueError:
            continue
    return None


def seconds_blocked(db: Session, ip: ClientIp) -> int:
    """How long until another login try is allowed. 0 means now."""
    limits: list[tuple[int, list[ColumnElement[bool]]]] = [
        (MAX_FAILURES_PER_IP, [LoginAttempt.ip == ip]),
        (MAX_FAILURES_OVERALL, []),
    ]
    wait = 0.0
    for limit, conditions in limits:
        # The caller is blocked until the limit-th newest failure leaves the window.
        remaining = db.scalar(
            select(func.extract("epoch", LoginAttempt.attempted_at + RATE_WINDOW - func.now()))
            .where(
                LoginAttempt.succeeded.is_(False),
                LoginAttempt.attempted_at > func.now() - RATE_WINDOW,
                *conditions,
            )
            .order_by(LoginAttempt.attempted_at.desc())
            .offset(limit - 1)
            .limit(1)
        )
        if remaining is not None:
            wait = max(wait, float(remaining))
    return math.ceil(wait)


@public_router.post(
    "/login",
    dependencies=[Depends(require_allowed_origin)],
    responses=error_responses(401, 403, 429, 503),
)
def login(body: LoginRequest, request: Request, response: Response) -> SessionResponse:
    settings: Settings = request.app.state.settings
    if settings.app_password_hash is None:
        raise ApiError(503, "login_not_configured", "Login is not configured")

    ip = client_ip(request)
    token = new_token()
    expires_at = datetime.now(UTC) + SESSION_LIFETIME
    # One try at a time (there is one instance), so parallel requests cannot all pass the
    # limit before any is recorded, or each claim Argon2's memory at once.
    with request.app.state.login_lock, database_session(request.app.state.session_factory) as db:
        with db.begin():
            wait = seconds_blocked(db, ip)
            if wait:
                # Not recorded, so a lockout always expires.
                raise ApiError(
                    429,
                    "too_many_attempts",
                    "Too many failed logins. Try again later.",
                    headers={"Retry-After": str(wait)},
                )
            succeeded = verify_password(
                settings.app_password_hash.get_secret_value(), body.password.get_secret_value()
            )
            db.add(LoginAttempt(ip=ip, succeeded=succeeded))
            if succeeded:
                db.execute(delete(AuthSession).where(AuthSession.expires_at <= func.now()))
                previous = request.cookies.get(SESSION_COOKIE)
                if previous:
                    db.execute(
                        delete(AuthSession).where(AuthSession.token_hash == token_digest(previous))
                    )
                db.add(AuthSession(token_hash=token_digest(token), expires_at=expires_at))

    # Raised after the commit, so the failed try stays recorded.
    if not succeeded:
        raise ApiError(401, "wrong_password", "Wrong password")

    response.set_cookie(
        SESSION_COOKIE,
        token,
        max_age=int(SESSION_LIFETIME.total_seconds()),
        path=COOKIE_PATH,
        secure=True,
        httponly=True,
        samesite="lax",
    )
    return SessionResponse(method="session", expires_at=expires_at)


@router.post("/logout", status_code=204, responses=error_responses(403, 503))
def logout(
    request: Request, response: Response, identity: Annotated[Identity, Depends(require_auth)]
) -> None:
    if identity.token_hash is not None:
        with database_session(request.app.state.session_factory) as db, db.begin():
            db.execute(delete(AuthSession).where(AuthSession.token_hash == identity.token_hash))
    response.delete_cookie(
        SESSION_COOKIE, path=COOKIE_PATH, secure=True, httponly=True, samesite="lax"
    )


@router.get("/session", responses=error_responses(503))
def read_session(identity: Annotated[Identity, Depends(require_auth)]) -> SessionResponse:
    return SessionResponse(method=identity.method, expires_at=identity.expires_at)
