"""The stored exchange records, read only. Those of a deleted connection are included."""

from typing import Annotated, Any
from uuid import UUID

from fastapi import APIRouter, Query, Request
from sqlalchemy import ColumnElement, exists, func, select

from app.api.schemas import (
    CashEventList,
    CashEventResponse,
    FillList,
    FillResponse,
    InstrumentList,
    InstrumentResponse,
)
from app.core.errors import error_responses
from app.db.models import CashEvent, Fill, Instrument, TradeFill
from app.db.session import database_session
from app.exchanges.base import ZonedTime
from app.trades.types import CashKind

router = APIRouter(tags=["records"])

# `from` is included and `to` is not. Both need a time zone.
FromTime = Annotated[ZonedTime | None, Query(alias="from")]
ToTime = Annotated[ZonedTime | None, Query(alias="to")]
# Capped so the offset always fits in the database's integer.
Page = Annotated[int, Query(ge=1, le=1_000_000)]
PageSize = Annotated[int, Query(ge=1, le=500)]


def columns_of(row: Fill | CashEvent) -> dict[str, Any]:
    return {column.key: getattr(row, column.key) for column in row.__table__.columns}


@router.get("/fills", responses=error_responses(503))
def list_fills(
    request: Request,
    connection_id: UUID | None = None,
    instrument_id: UUID | None = None,
    start: FromTime = None,
    end: ToTime = None,
    unmatched: bool = False,
    page: Page = 1,
    page_size: PageSize = 100,
) -> FillList:
    """Newest first. `unmatched=true` keeps only the fills that no trade uses."""
    conditions: list[ColumnElement[bool]] = []
    if connection_id is not None:
        conditions.append(Fill.connection_id == connection_id)
    if instrument_id is not None:
        conditions.append(Fill.instrument_id == instrument_id)
    if start is not None:
        conditions.append(Fill.executed_at >= start)
    if end is not None:
        conditions.append(Fill.executed_at < end)
    if unmatched:
        conditions.append(~exists().where(TradeFill.fill_id == Fill.id))

    with database_session(request.app.state.session_factory) as db:
        total = db.scalar(select(func.count()).select_from(Fill).where(*conditions)) or 0
        rows = db.execute(
            select(Fill, Instrument)
            .join(Instrument, Instrument.id == Fill.instrument_id)
            .where(*conditions)
            # The reverse of the order trades are built in.
            .order_by(
                Fill.executed_at.desc(),
                Fill.sequence.desc().nulls_first(),
                Fill.external_id.desc(),
                Fill.id.desc(),
            )
            .limit(page_size)
            .offset((page - 1) * page_size)
        )
        items = [
            FillResponse.model_validate(
                {**columns_of(fill), "instrument": InstrumentResponse.model_validate(instrument)}
            )
            for fill, instrument in rows
        ]
    return FillList(items=items, total=total, page=page, page_size=page_size)


@router.get("/cash-events", responses=error_responses(503))
def list_cash_events(
    request: Request,
    connection_id: UUID | None = None,
    instrument_id: UUID | None = None,
    start: FromTime = None,
    end: ToTime = None,
    kind: CashKind | None = None,
    trade_id: UUID | None = None,
    unassigned: bool = False,
    page: Page = 1,
    page_size: PageSize = 100,
) -> CashEventList:
    """Newest first. `unassigned=true` keeps only the events that belong to no trade."""
    conditions: list[ColumnElement[bool]] = []
    if connection_id is not None:
        conditions.append(CashEvent.connection_id == connection_id)
    if instrument_id is not None:
        conditions.append(CashEvent.instrument_id == instrument_id)
    if start is not None:
        conditions.append(CashEvent.occurred_at >= start)
    if end is not None:
        conditions.append(CashEvent.occurred_at < end)
    if kind is not None:
        conditions.append(CashEvent.kind == kind)
    if trade_id is not None:
        conditions.append(CashEvent.trade_id == trade_id)
    if unassigned:
        conditions.append(CashEvent.trade_id.is_(None))

    with database_session(request.app.state.session_factory) as db:
        total = db.scalar(select(func.count()).select_from(CashEvent).where(*conditions)) or 0
        rows = db.execute(
            select(CashEvent, Instrument)
            # Some events belong to no market.
            .outerjoin(Instrument, Instrument.id == CashEvent.instrument_id)
            .where(*conditions)
            .order_by(CashEvent.occurred_at.desc(), CashEvent.id.desc())
            .limit(page_size)
            .offset((page - 1) * page_size)
        )
        items = [
            CashEventResponse.model_validate(
                {
                    **columns_of(event),
                    "instrument": InstrumentResponse.model_validate(instrument)
                    if instrument
                    else None,
                }
            )
            for event, instrument in rows
        ]
    return CashEventList(items=items, total=total, page=page, page_size=page_size)


@router.get("/instruments", responses=error_responses(503))
def list_instruments(request: Request) -> InstrumentList:
    """Every market seen so far."""
    with database_session(request.app.state.session_factory) as db:
        rows = db.scalars(select(Instrument).order_by(Instrument.exchange, Instrument.native_key))
        return InstrumentList(items=[InstrumentResponse.model_validate(row) for row in rows])
