import time

from fastapi import APIRouter, Request
from sqlalchemy import Engine

from app.api.schemas import DatabaseStatus, HealthResponse, MessageResponse, StatusResponse
from app.core.settings import Settings
from app.db.session import ping_database

root_router = APIRouter(tags=["system"])
api_router = APIRouter(tags=["system"])


@root_router.get("/")
def read_root() -> MessageResponse:
    return MessageResponse(message="Hello World")


@api_router.get("/healthz")
def healthz() -> HealthResponse:
    """Liveness check for App Platform. Public, and checks no dependencies."""
    return HealthResponse(status="ok")


def database_status(engine: Engine | None) -> DatabaseStatus:
    if engine is None:
        return DatabaseStatus(status="not_configured")
    latency_ms = ping_database(engine)
    if latency_ms is None:
        return DatabaseStatus(status="error")
    return DatabaseStatus(status="ok", latency_ms=round(latency_ms, 1))


@api_router.get("/status")
def read_status(request: Request) -> StatusResponse:
    """State of the app and its dependencies. Always 200; read `status` for the result.

    TODO: require a session once login exists. Until then, never add anything sensitive here.
    """
    settings: Settings = request.app.state.settings
    database = database_status(request.app.state.db_engine)
    return StatusResponse(
        status="ok" if database.status == "ok" else "degraded",
        environment=settings.environment,
        uptime_seconds=int(time.monotonic() - request.app.state.started_at),
        database=database,
    )
