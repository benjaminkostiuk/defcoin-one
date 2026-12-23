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
    ConnectionTest,
    ConnectionTestResult,
    ConnectionUpdate,
)
from app.core.errors import ApiError, error_responses
from app.db.models import (
    ADDRESS_INDEX,
    NICKNAME_INDEX,
    CashEvent,
    Connection,
    Fill,
    SyncRun,
    Trade,
    TradeJournal,
)
from app.db.session import database_session
from app.exchanges.base import (
    ConfigChecker,
    ConfigRejected,
    ExchangeAdapter,
    ExchangeUnreachable,
)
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


def checked_config(adapter: ExchangeAdapter, config: dict[str, Any]) -> dict[str, Any]:
    """The config to store, once the exchange agrees too when it can say.

    This calls the exchange, so never run it while holding a database transaction.
    """
    stored = validated_config(adapter, config)
    if isinstance(adapter, ConfigChecker):
        try:
            adapter.check_config(stored)
        except ConfigRejected as error:
            fields = {f"config.{name}": message for name, message in error.fields.items()}
            raise ApiError(
                422, "invalid_request", "The request is not valid", fields=fields
            ) from None
        except ExchangeUnreachable:
            raise ApiError(
                503,
                "exchange_unreachable",
                f"Couldn't reach {adapter.name} to check these settings",
            ) from None
    return stored


# What each unique index reports when a request would break it.
CONFLICTS = {
    NICKNAME_INDEX: (
        "nickname_taken",
        "Another connection already has this nickname",
        "nickname",
        "Already in use",
    ),
    ADDRESS_INDEX: (
        "address_taken",
        "Another connection already uses this address",
        "config.address",
        "Already connected",
    ),
}


@contextmanager
def unique_connection() -> Iterator[None]:
    """Report a taken nickname or address. The index decides, so two requests cannot both win."""
    try:
        yield
    except IntegrityError as error:
        cause = error.orig
        conflict = (
            CONFLICTS.get(cause.diag.constraint_name or "")
            if isinstance(cause, UniqueViolation)
            else None
        )
        if conflict is None:
            raise
        code, message, field, reason = conflict
        raise ApiError(409, code, message, fields={field: reason}) from None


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


def supported_exchange(key: str) -> ExchangeAdapter:
    adapter = ADAPTERS.get(key)
    if adapter is None:
        raise ApiError(
            422,
            "unknown_exchange",
            "This exchange is not supported",
            fields={"exchange": "Not a supported exchange"},
        )
    return adapter


@router.post("/test", responses=error_responses(403, 409, 503))
def check_connection(body: ConnectionTest) -> ConnectionTestResult:
    """Check settings with the exchange before they are saved. Stores nothing (C-3)."""
    adapter = supported_exchange(body.exchange)
    if not isinstance(adapter, ConfigChecker):
        raise ApiError(409, "test_not_supported", "This exchange has nothing to check")
    checked_config(adapter, body.config)
    return ConnectionTestResult(ok=True)


@router.post("", status_code=201, responses=error_responses(403, 409, 503))
def create_connection(body: ConnectionCreate, request: Request) -> ConnectionResponse:
    adapter = supported_exchange(body.exchange)
    connection = Connection(
        exchange=adapter.key,
        nickname=body.nickname,
        config=checked_config(adapter, body.config),
    )
    factory = request.app.state.session_factory
    with unique_connection(), database_session(factory) as db, db.begin():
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
    config = None
    if body.config is not None:
        # Asked of the exchange first, in a short read, so no row stays locked meanwhile.
        with database_session(factory) as db:
            adapter = ADAPTERS[live_connection(db, connection_id).exchange]
        config = checked_config(adapter, body.config)
    with unique_connection(), database_session(factory) as db, db.begin():
        connection = live_connection(db, connection_id, lock=True)
        adapter = ADAPTERS[connection.exchange]
        if body.sync_enabled and not adapter.capabilities.api:
            raise ApiError(409, "sync_not_supported", "This exchange cannot be synced yet")
        if body.nickname is not None:
            connection.nickname = body.nickname
        if config is not None:
            connection.config = config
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
