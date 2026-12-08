from collections.abc import Iterator
from contextlib import contextmanager
from typing import Any
from uuid import UUID

from fastapi import APIRouter, Request
from psycopg.errors import UniqueViolation
from pydantic import ValidationError
from sqlalchemy import delete, func, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.api.schemas import (
    ConnectionCreate,
    ConnectionList,
    ConnectionResponse,
    ConnectionUpdate,
)
from app.core.errors import ApiError, error_responses
from app.db.models import (
    NICKNAME_INDEX,
    CashEvent,
    Connection,
    Fill,
    SyncRun,
    Trade,
    TradeJournal,
)
from app.db.session import database_session
from app.exchanges.base import ExchangeAdapter
from app.exchanges.registry import ADAPTERS

router = APIRouter(prefix="/connections", tags=["connections"])


def not_found() -> ApiError:
    return ApiError(404, "connection_not_found", "There is no such connection")


def validated_config(adapter: ExchangeAdapter, config: dict[str, Any]) -> dict[str, Any]:
    """The config to store: checked by the adapter, with defaults filled in."""
    try:
        return adapter.config_model.model_validate(config).model_dump(mode="json")
    except ValidationError as error:
        fields = {
            ".".join(["config", *map(str, problem["loc"])]): problem["msg"]
            for problem in error.errors()
        }
        raise ApiError(422, "invalid_request", "The request is not valid", fields=fields) from None


@contextmanager
def unique_nickname() -> Iterator[None]:
    """Report a taken nickname. The index decides, so two requests cannot both win."""
    try:
        yield
    except IntegrityError as error:
        cause = error.orig
        if isinstance(cause, UniqueViolation) and cause.diag.constraint_name == NICKNAME_INDEX:
            raise ApiError(
                409,
                "nickname_taken",
                "Another connection already has this nickname",
                fields={"nickname": "Already in use"},
            ) from None
        raise


def live_connection(db: Session, connection_id: UUID, *, lock: bool = False) -> Connection:
    query = select(Connection).where(
        Connection.id == connection_id, Connection.deleted_at.is_(None)
    )
    if lock:
        query = query.with_for_update()
    connection = db.scalar(query)
    if connection is None:
        raise not_found()
    return connection


@router.get("", responses=error_responses(503))
def list_connections(request: Request) -> ConnectionList:
    with database_session(request.app.state.session_factory) as db:
        connections = db.scalars(
            select(Connection)
            .where(Connection.deleted_at.is_(None))
            .order_by(Connection.created_at, Connection.id)
        )
        return ConnectionList(items=[ConnectionResponse.model_validate(row) for row in connections])


@router.post("", status_code=201, responses=error_responses(403, 409, 503))
def create_connection(body: ConnectionCreate, request: Request) -> ConnectionResponse:
    adapter = ADAPTERS.get(body.exchange)
    if adapter is None:
        raise ApiError(
            422,
            "unknown_exchange",
            "This exchange is not supported",
            fields={"exchange": "Not a supported exchange"},
        )
    connection = Connection(
        exchange=adapter.key,
        nickname=body.nickname,
        config=validated_config(adapter, body.config),
    )
    factory = request.app.state.session_factory
    with unique_nickname(), database_session(factory) as db, db.begin():
        db.add(connection)
        db.flush()
        return ConnectionResponse.model_validate(connection)


@router.get("/{connection_id}", responses=error_responses(404, 503))
def read_connection(connection_id: UUID, request: Request) -> ConnectionResponse:
    with database_session(request.app.state.session_factory) as db:
        return ConnectionResponse.model_validate(live_connection(db, connection_id))


@router.patch("/{connection_id}", responses=error_responses(403, 404, 409, 503))
def update_connection(
    connection_id: UUID, body: ConnectionUpdate, request: Request
) -> ConnectionResponse:
    factory = request.app.state.session_factory
    with unique_nickname(), database_session(factory) as db, db.begin():
        connection = live_connection(db, connection_id, lock=True)
        adapter = ADAPTERS[connection.exchange]
        if body.sync_enabled and not adapter.capabilities.api:
            raise ApiError(409, "sync_not_supported", "This exchange cannot be synced yet")
        if body.nickname is not None:
            connection.nickname = body.nickname
        if body.config is not None:
            connection.config = validated_config(adapter, body.config)
        if body.sync_enabled is not None:
            connection.sync_enabled = body.sync_enabled
        db.flush()
        return ConnectionResponse.model_validate(connection)


@router.delete("/{connection_id}", status_code=204, responses=error_responses(403, 404, 503))
def delete_connection(connection_id: UUID, request: Request, erase_trades: bool = False) -> None:
    """Hide the connection. Its imported records stay unless `erase_trades` is true."""
    with database_session(request.app.state.session_factory) as db, db.begin():
        # This locks the row, so an import in progress finishes before anything is erased.
        deleted = db.scalar(
            update(Connection)
            .where(Connection.id == connection_id, Connection.deleted_at.is_(None))
            .values(deleted_at=func.now())
            .returning(Connection.id)
        )
        if deleted is None:
            raise not_found()
        if erase_trades:
            # Journals have no cascade, so they go first. Images are kept, detached.
            trade_ids = select(Trade.id).where(Trade.connection_id == connection_id)
            db.execute(
                delete(TradeJournal).where(TradeJournal.trade_id.in_(trade_ids)),
                execution_options={"synchronize_session": False},
            )
            # In this order: fills and cash events point to the run that wrote them. Deleting
            # a trade also removes its links to fills.
            for table in (CashEvent, Trade, Fill, SyncRun):
                db.execute(delete(table).where(table.connection_id == connection_id))
