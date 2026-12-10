import re
from collections import defaultdict
from collections.abc import Iterable, Sequence
from datetime import date
from decimal import Decimal
from typing import Annotated, Any, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, Query, Request
from sqlalchemy import ColumnElement, DateTime, Row, Select, cast, func, literal, select
from sqlalchemy.orm import Session
from sqlalchemy.sql.base import ReadOnlyColumnCollection

from app.api.records import Page, PageSize, columns_of
from app.api.schemas import (
    CashEventResponse,
    ImageResponse,
    InstrumentResponse,
    JournalResponse,
    Outcome,
    TradeConnection,
    TradeDetail,
    TradeFillResponse,
    TradeList,
    TradeRow,
    TradeSources,
    TradeStatus,
    TradeSummary,
)
from app.core.errors import ApiError, error_responses
from app.core.numbers import plain_decimal
from app.db.models import (
    CashEvent,
    Connection,
    Fill,
    Image,
    Instrument,
    Trade,
    TradeFill,
    TradeJournal,
)
from app.db.session import database_session
from app.exchanges.base import NO_CONTROL_CHARACTERS
from app.trades.calculations import rounded
from app.trades.types import Direction
from app.trades.view import TRADE_VIEW

router = APIRouter(prefix="/trades", tags=["trades"])

EASTERN_ZONE = "America/New_York"
PREVIEW_LENGTH = 200
IMAGE_MARKDOWN = re.compile(r"!\[[^\]]*\]\([^)]*\)")

SortField = Literal[
    "opened_at",
    "closed_at",
    "duration_seconds",
    "size",
    "open_price",
    "close_price",
    "stop_loss",
    "take_profit",
    "initial_risk",
    "gross_pnl",
    "fees",
    "funding",
    "net_pnl",
    "pnl_pct",
    "return_on_margin_pct",
    "return_on_equity_pct",
    "r_multiple",
    "expected_rr",
]
Order = Literal["asc", "desc"]
DateField = Literal["closed", "opened"]


def scope_filters(
    connection_id: UUID | None = None,
    instrument_id: UUID | None = None,
    direction: Direction | None = None,
    # Open trades have no outcome yet, so they never match one.
    outcome: Outcome | None = None,
    # Matched whole, ignoring case.
    strategy: Annotated[str | None, Query(max_length=200, pattern=NO_CONTROL_CHARACTERS)] = None,
) -> list[ColumnElement[bool]]:
    """Which trades, whenever they happened."""
    view = TRADE_VIEW.c
    conditions: list[ColumnElement[bool]] = []
    if connection_id is not None:
        conditions.append(view.connection_id == connection_id)
    if instrument_id is not None:
        conditions.append(view.instrument_id == instrument_id)
    if direction is not None:
        conditions.append(view.direction == direction)
    if outcome is not None:
        conditions.append(view.outcome == outcome)
    if strategy is not None:
        conditions.append(func.lower(view.strategy) == func.lower(strategy))
    return conditions


def eastern_midnight(day: date, *, days_later: int = 0) -> ColumnElement[Any]:
    """The instant an ET day starts. Postgres knows when the clocks change."""
    local = cast(literal(day), DateTime) + func.make_interval(0, 0, 0, days_later)
    return func.timezone(EASTERN_ZONE, local)


def date_filters(
    date_field: DateField = "closed",
    # ET days, both included.
    from_date: date | None = None,
    to_date: date | None = None,
) -> list[ColumnElement[bool]]:
    column = TRADE_VIEW.c.closed_at if date_field == "closed" else TRADE_VIEW.c.opened_at
    conditions: list[ColumnElement[bool]] = []
    if from_date is not None:
        conditions.append(column >= eastern_midnight(from_date))
    if to_date is not None:
        conditions.append(column < eastern_midnight(to_date, days_later=1))
    return conditions


ScopeFilters = Annotated[list[ColumnElement[bool]], Depends(scope_filters)]
DateFilters = Annotated[list[ColumnElement[bool]], Depends(date_filters)]


def totals(columns: ReadOnlyColumnCollection[str, Any]) -> list[ColumnElement[Any]]:
    """What a set of trades adds up to. A sum of nothing is blank, not zero."""
    count = func.count()
    return [
        count.label("trades"),
        func.sum(columns.net_pnl).label("net_pnl"),
        func.sum(columns.r_multiple).label("r"),
        count.filter(columns.outcome == "win").label("wins"),
        count.filter(columns.outcome == "loss").label("losses"),
        count.filter(columns.outcome == "breakeven").label("breakevens"),
        count.filter(columns.r_multiple.is_(None)).label("missing_r"),
    ]


def trade_rows() -> Select[Any]:
    view = TRADE_VIEW.c
    return (
        select(TRADE_VIEW, Instrument, Connection)
        .join(Instrument, Instrument.id == view.instrument_id)
        .join(Connection, Connection.id == view.connection_id)
    )


def trade_fields(row: Row[Any]) -> dict[str, Any]:
    """A row of `trade_rows` as the fields the response models read."""
    values = dict(row._mapping)
    connection: Connection = values.pop("Connection")
    values["connection"] = TradeConnection(
        id=connection.id,
        nickname=connection.nickname,
        deleted=connection.deleted_at is not None,
    )
    values["instrument"] = InstrumentResponse.model_validate(values.pop("Instrument"))
    values["sources"] = TradeSources.model_validate(
        {name: values[f"{name}_source"] for name in TradeSources.model_fields}
    )
    return values


def notes_preview(notes: str | None) -> str | None:
    words = " ".join(IMAGE_MARKDOWN.sub(" ", notes or "").split())
    return words[:PREVIEW_LENGTH] or None


def trade_not_found() -> ApiError:
    return ApiError(404, "trade_not_found", "There is no such trade")


def locked_trade(db: Session, trade_id: UUID) -> Trade:
    """The trade, with its connection locked so no rebuild can change it underneath."""
    connection_id = db.scalar(select(Trade.connection_id).where(Trade.id == trade_id))
    if connection_id is None:
        raise trade_not_found()
    db.execute(select(Connection.id).where(Connection.id == connection_id).with_for_update())
    # Read again: a rebuild that held the lock may have merged it away.
    trade = db.get(Trade, trade_id)
    if trade is None:
        raise trade_not_found()
    return trade


def image_response(image: Image) -> ImageResponse:
    return ImageResponse(
        id=image.id,
        url=f"/api/v1/images/{image.id}",
        content_type=image.content_type,
        byte_size=image.byte_size,
        created_at=image.created_at,
    )


def journal_response(journal: TradeJournal | None) -> JournalResponse:
    if journal is not None:
        return JournalResponse.model_validate(journal)
    blank = dict.fromkeys(JournalResponse.model_fields)
    return JournalResponse.model_validate({**blank, "version": 0, "force_breakeven": False})


def decimal_places(value: Decimal) -> int:
    return len(plain_decimal(value).partition(".")[2])


def price_precision(instrument: InstrumentResponse, fill_prices: Iterable[Decimal]) -> int:
    """The instrument's price precision, or the most places among the fill prices."""
    if instrument.price_decimals is not None:
        return instrument.price_decimals
    return max(map(decimal_places, fill_prices), default=0)


def fill_prices(db: Session, trade_ids: Sequence[UUID]) -> dict[UUID, list[Decimal]]:
    """The prices each trade was filled at, in one query."""
    prices: defaultdict[UUID, list[Decimal]] = defaultdict(list)
    for trade_id, price in db.execute(
        select(TradeFill.trade_id, Fill.price)
        .join(Fill, Fill.id == TradeFill.fill_id)
        .where(TradeFill.trade_id.in_(trade_ids))
    ):
        prices[trade_id].append(price)
    return prices


def trade_detail(db: Session, trade_id: UUID) -> TradeDetail:
    row = db.execute(trade_rows().where(TRADE_VIEW.c.id == trade_id)).first()
    if row is None:
        raise trade_not_found()
    values = trade_fields(row)
    instrument: InstrumentResponse = values["instrument"]

    fills = [
        # The share of the fill, in place of the fill's own quantity and fee.
        TradeFillResponse.model_validate(
            {
                **columns_of(fill),
                "role": part.role,
                "quantity": part.quantity,
                "fill_quantity": fill.quantity,
                "fee": part.fee,
            }
        )
        for fill, part in db.execute(
            select(Fill, TradeFill)
            .join(TradeFill, TradeFill.fill_id == Fill.id)
            .where(TradeFill.trade_id == trade_id)
            # The order trades are built in.
            .order_by(Fill.executed_at, Fill.sequence.asc().nulls_last(), Fill.external_id)
        )
    ]
    events = db.scalars(
        select(CashEvent)
        .where(CashEvent.trade_id == trade_id)
        .order_by(CashEvent.occurred_at, CashEvent.id)
    )
    images = db.scalars(
        select(Image).where(Image.trade_id == trade_id).order_by(Image.created_at, Image.id)
    )
    return TradeDetail.model_validate(
        {
            **values,
            "price_decimals": price_precision(instrument, (fill.price for fill in fills)),
            "journal": journal_response(db.get(TradeJournal, trade_id)),
            "fills": fills,
            "cash_events": [
                CashEventResponse.model_validate({**columns_of(event), "instrument": instrument})
                for event in events
            ],
            "images": [image_response(image) for image in images],
        }
    )


@router.get("", responses=error_responses(503))
def list_trades(
    request: Request,
    scope: ScopeFilters,
    dates: DateFilters,
    status: TradeStatus | None = None,
    sort: SortField = "closed_at",
    order: Order = "desc",
    page: Page = 1,
    page_size: PageSize = 50,
) -> TradeList:
    """Sorted across every page, with blanks last either way. Newest closed first by default."""
    view = TRADE_VIEW.c
    conditions = [*scope, *dates]
    if status is not None:
        conditions.append(view.status == status)
    column = view[sort]
    ordering = column.asc() if order == "asc" else column.desc()

    with database_session(request.app.state.session_factory) as db:
        total = db.scalar(select(func.count()).select_from(TRADE_VIEW).where(*conditions)) or 0
        rows = db.execute(
            trade_rows()
            .where(*conditions)
            .order_by(ordering.nulls_last(), view.opened_at.desc(), view.id.desc())
            .limit(page_size)
            .offset((page - 1) * page_size)
        )
        found = [trade_fields(row) for row in rows]
        prices = fill_prices(db, [values["id"] for values in found])
        items = [
            TradeRow.model_validate(
                {
                    **values,
                    "price_decimals": price_precision(
                        values["instrument"], prices.get(values["id"], [])
                    ),
                    "notes_preview": notes_preview(values["notes_md"]),
                }
            )
            for values in found
        ]
    return TradeList(items=items, total=total, page=page, page_size=page_size)


# Declared before `/{trade_id}`, which would otherwise take "summary" for an ID.
@router.get("/summary", responses=error_responses(503))
def read_trade_summary(request: Request, scope: ScopeFilters, dates: DateFilters) -> TradeSummary:
    """Totals over the closed trades that match."""
    view = TRADE_VIEW.c
    with database_session(request.app.state.session_factory) as db:
        row = db.execute(select(*totals(view)).where(view.status == "closed", *scope, *dates)).one()
    decided = row.wins + row.losses
    return TradeSummary(
        count=row.trades,
        net_pnl=row.net_pnl,
        wins=row.wins,
        losses=row.losses,
        breakevens=row.breakevens,
        win_rate_pct=rounded(Decimal(100 * row.wins) / decided) if decided else None,
        total_r=row.r,
        missing_r=row.missing_r,
    )


@router.get("/{trade_id}", responses=error_responses(404, 503))
def read_trade(trade_id: UUID, request: Request) -> TradeDetail:
    with database_session(request.app.state.session_factory) as db:
        return trade_detail(db, trade_id)
