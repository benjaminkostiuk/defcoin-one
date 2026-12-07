"""Stubs: the shape of API sync, for when an exchange supports it."""

from uuid import UUID

from fastapi import APIRouter, Request

from app.api.connections import live_connection
from app.api.schemas import SyncRunList, SyncRunResponse
from app.core.errors import ApiError, error_responses
from app.db.session import database_session
from app.exchanges.registry import ADAPTERS

router = APIRouter(tags=["sync"])


def not_implemented() -> ApiError:
    return ApiError(501, "not_implemented", "Sync is not available yet")


@router.post(
    "/connections/{connection_id}/sync",
    status_code=202,
    responses=error_responses(403, 404, 409, 501, 503),
)
def sync_connection(connection_id: UUID, request: Request) -> SyncRunResponse:
    with database_session(request.app.state.session_factory) as db:
        connection = live_connection(db, connection_id)
    if not ADAPTERS[connection.exchange].capabilities.api:
        raise ApiError(409, "sync_not_supported", "This exchange cannot be synced yet")
    raise not_implemented()


@router.get("/sync-runs", responses=error_responses(501, 503))
def list_sync_runs() -> SyncRunList:
    raise not_implemented()


@router.get("/sync-runs/{run_id}", responses=error_responses(501, 503))
def read_sync_run(run_id: UUID) -> SyncRunResponse:
    raise not_implemented()
