"""Stored trades with chosen values, for testing what is read back from them."""

from datetime import UTC, datetime, timedelta
from decimal import Decimal
from typing import Any
from uuid import UUID

from fastapi.testclient import TestClient
from sqlalchemy import func, select

from app.db.models import Connection, Instrument, Trade, TradeJournal
from tests.helpers import BEARER
from tests.test_imports import database

START = datetime(2026, 1, 5, 14, 0, tzinfo=UTC)
AMOUNTS = {
    "max_size",
    "open_price",
    "close_price",
    "open_value",
    "gross_pnl",
    "fees",
    "funding",
    "net_pnl",
    "exchange_stop_loss",
    "exchange_take_profit",
    "estimated_stop_loss",
    "estimated_take_profit",
    "margin_used",
    "equity_at_open",
    "stop_loss",
    "take_profit",
    "pnl_pct",
    "return_on_margin_pct",
    "return_on_equity_pct",
    "r_multiple",
    "expected_rr",
}


def decimals(values: dict[str, Any]) -> dict[str, Any]:
    return {
        name: Decimal(value) if name in AMOUNTS and value is not None else value
        for name, value in values.items()
    }


def add_trade(
    database_url: str,
    *,
    nickname: str = "Main",
    asset: str = "BTC",
    journal: dict[str, Any] | None = None,
    **columns: Any,
) -> UUID:
    """A closed long of 2 from 100 to 110, an hour long, unless told otherwise.

    The connection and instrument are created the first time they are named.
    """
    status = columns.get("status", "closed")
    closed = status == "closed"
    opened_at = columns.get("opened_at", START)
    values: dict[str, Any] = {
        "direction": "long",
        "status": status,
        "close_reason": "trade" if closed else None,
        "opened_at": opened_at,
        "closed_at": opened_at + timedelta(hours=1) if closed else None,
        "max_size": "2",
        "open_price": "100",
        "close_price": "110" if closed else None,
        "open_value": "200",
        "gross_pnl": "20" if closed else None,
        "fees": "0",
        "funding": "0",
        "net_pnl": "20" if closed else None,
        **columns,
    }
    with database(database_url) as db, db.begin():
        connection = db.scalar(select(Connection).where(Connection.nickname == nickname))
        if connection is None:
            connection = Connection(exchange="variational", nickname=nickname)
            db.add(connection)
        native_key = f"perpetual_future:{asset}"
        instrument = db.scalar(select(Instrument).where(Instrument.native_key == native_key))
        if instrument is None:
            instrument = Instrument(
                exchange="variational",
                native_key=native_key,
                contract_type="perpetual_future",
                base_asset=asset,
            )
            db.add(instrument)
        db.flush()
        trade = Trade(connection_id=connection.id, instrument_id=instrument.id, **decimals(values))
        db.add(trade)
        db.flush()
        if journal is not None:
            db.add(TradeJournal(trade_id=trade.id, **decimals(journal)))
        return trade.id


def delete_connection(database_url: str, nickname: str) -> None:
    with database(database_url) as db, db.begin():
        connection = db.scalars(select(Connection).where(Connection.nickname == nickname)).one()
        connection.deleted_at = func.now()


def get(api: TestClient, path: str, **params: Any) -> Any:
    response = api.get(f"/api/v1/{path}", params=params, headers=BEARER)
    assert response.status_code == 200, response.text
    return response.json()
