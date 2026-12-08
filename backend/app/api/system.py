import logging
import time

from fastapi import APIRouter, Request
from sqlalchemy import Engine

from app.api.schemas import (
    DatabaseStatus,
    HealthResponse,
    ImageStorageStatus,
    StatusResponse,
)
from app.core.settings import Settings
from app.db.session import ping_database
from app.storage.base import ImageStore, StorageError

logger = logging.getLogger(__name__)

public_router = APIRouter(tags=["system"])
router = APIRouter(tags=["system"])


@public_router.get("/healthz")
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


def image_storage_status(store: ImageStore | None) -> ImageStorageStatus:
    if store is None:
        return ImageStorageStatus(status="not_configured")
    started = time.perf_counter()
    try:
        store.check()
    except StorageError as error:
        logger.warning("Image storage check failed: %s", error)
        return ImageStorageStatus(status="error")
    latency_ms = (time.perf_counter() - started) * 1000
    return ImageStorageStatus(status="ok", latency_ms=round(latency_ms, 1))


@router.get("/status")
def read_status(request: Request) -> StatusResponse:
    """State of the app and its dependencies. Read `status` for the result.

    A session login needs the database, so while it is down only the API key gets this report.
    """
    settings: Settings = request.app.state.settings
    database = database_status(request.app.state.db_engine)
    image_storage = image_storage_status(request.app.state.image_store)
    healthy = database.status == "ok" and image_storage.status == "ok"
    return StatusResponse(
        status="ok" if healthy else "degraded",
        environment=settings.environment,
        uptime_seconds=int(time.monotonic() - request.app.state.started_at),
        database=database,
        image_storage=image_storage,
    )
