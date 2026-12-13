import logging
from datetime import timedelta
from typing import Any
from uuid import UUID

from fastapi import APIRouter, Request
from sqlalchemy import case, func, select

from app.api.records import FromTime, ToTime
from app.api.schemas import (
    CandleResponse,
    CandleSeries,
    PriceResponse,
    UnrealizedPnl,
    UnrealizedPnlList,
)
from app.api.trades import trade_not_found
from app.core.errors import ApiError, error_responses
from app.db.models import Instrument, Trade, TradeFill
from app.db.session import database_session
from app.marketdata.base import INTERVAL_SECONDS, INTERVALS, Interval, MarketDataError, Ticker
from app.marketdata.service import MarketData, Resolved
from app.trades.calculations import unrealized_pnl
from app.trades.view import TRADE_VIEW

logger = logging.getLogger(__name__)

router = APIRouter(tags=["market data"])

# Around the trade, so its first and last fills are not at the edge of the chart.
PADDING_CANDLES = 30
# Five requests to the source at most, so one chart cannot use up its rate limit.
MAX_CANDLES = 1500
UNAVAILABLE = "The price source is unavailable"


def match_fields(resolved: Resolved, source: str) -> dict[str, Any]:
    mapping = resolved.mapping
    found = mapping.product_id is not None
    return {
        "supported": found,
        "reason": mapping.reason,
        "source": source if found else None,
        "product_id": mapping.product_id,
        "market_type": mapping.market_type,
        "match_source": mapping.match_source,
    }


def unavailable(error: MarketDataError) -> ApiError:
    logger.warning("Price source request failed: %s", error)
    return ApiError(502, "market_data_unavailable", UNAVAILABLE)


def resolve_instrument(request: Request, instrument: Instrument) -> Resolved:
    market_data: MarketData = request.app.state.market_data
    # The session is closed before the price source is asked for anything more, so no
    # database connection is held while waiting on it.
    with database_session(request.app.state.session_factory) as db:
        try:
            return market_data.resolve(db, instrument)
        except MarketDataError as error:
            raise unavailable(error) from None


def places(increment: Any) -> int | None:
    return max(0, -increment.normalize().as_tuple().exponent) if increment is not None else None


@router.get("/trades/{trade_id}/candles", responses=error_responses(404, 502, 503))
def read_trade_candles(
    trade_id: UUID,
    request: Request,
    interval: Interval = "5m",
    start: FromTime = None,
    end: ToTime = None,
) -> CandleSeries:
    """Public candles for the trade's market. Fetched when asked and never stored.

    With no range, the trade plus some candles either side. `from` is included, `to` is not.
    """
    market_data: MarketData = request.app.state.market_data
    with database_session(request.app.state.session_factory) as db:
        row = db.execute(
            select(Trade.opened_at, Trade.closed_at, Instrument)
            .join(Instrument, Instrument.id == Trade.instrument_id)
            .where(Trade.id == trade_id)
        ).first()
        if row is None:
            raise trade_not_found()
        opened_at, closed_at, instrument = row
    resolved = resolve_instrument(request, instrument)

    step = timedelta(seconds=INTERVAL_SECONDS[interval])
    now = market_data.clock()
    start = start or opened_at - PADDING_CANDLES * step
    end = end or min((closed_at or now) + PADDING_CANDLES * step, now + step)
    if end <= start:
        raise ApiError(
            422, "invalid_range", "`to` must be after `from`", fields={"to": "too early"}
        )
    if (end - start) / step > MAX_CANDLES:
        raise ApiError(
            422,
            "range_too_large",
            f"A range can hold at most {MAX_CANDLES} candles of this size",
            fields={"to": "too late"},
        )

    candles = []
    if resolved.mapping.product_id is not None:
        try:
            candles = market_data.candles(resolved, interval, start, end)
        except MarketDataError as error:
            raise unavailable(error) from None
    return CandleSeries.model_validate(
        {
            **match_fields(resolved, market_data.source.name),
            "interval": interval,
            "available_intervals": INTERVALS,
            "price_decimals": places(resolved.product.price_increment)
            if resolved.product
            else None,
            "candles": [
                CandleResponse(
                    time=candle.start,
                    open=candle.open,
                    high=candle.high,
                    low=candle.low,
                    close=candle.close,
                    volume=candle.volume,
                )
                for candle in candles
            ],
        }
    )


def quote_for(request: Request, instrument: Instrument) -> tuple[dict[str, Any], Ticker | None]:
    """An instrument's match and last price. A failing source is a reason here, not an error."""
    market_data: MarketData = request.app.state.market_data
    try:
        with database_session(request.app.state.session_factory) as db:
            resolved = market_data.resolve(db, instrument)
    except MarketDataError as error:
        logger.warning("Price source request failed: %s", error)
        unknown = {"source": None, "product_id": None, "market_type": None, "match_source": "none"}
        return {"supported": False, "reason": UNAVAILABLE, **unknown}, None
    fields = match_fields(resolved, market_data.source.name)
    if resolved.mapping.product_id is None:
        return fields, None
    try:
        return fields, market_data.ticker(resolved)
    except MarketDataError as error:
        logger.warning("Price source request failed: %s", error)
        return {**fields, "reason": UNAVAILABLE}, None


@router.get("/trades/unrealized", responses=error_responses(503))
def list_unrealized_pnl(request: Request) -> UnrealizedPnlList:
    """What each open trade has gained or lost at the current price, on what is still open.

    An estimate from the public price source, without fees or funding. A trade that can't be
    priced says why and doesn't stop the others.
    """
    still_open = (
        select(
            func.sum(
                case((TradeFill.role == "open", TradeFill.quantity), else_=-TradeFill.quantity)
            )
        )
        .where(TradeFill.trade_id == TRADE_VIEW.c.id)
        .scalar_subquery()
    )
    with database_session(request.app.state.session_factory) as db:
        rows = db.execute(
            select(
                TRADE_VIEW.c.id,
                TRADE_VIEW.c.direction,
                TRADE_VIEW.c.open_price,
                still_open.label("quantity"),
                Instrument,
            )
            .join(Instrument, Instrument.id == TRADE_VIEW.c.instrument_id)
            .where(TRADE_VIEW.c.status == "open")
            .order_by(TRADE_VIEW.c.opened_at.desc(), TRADE_VIEW.c.id)
        ).all()

    items = []
    for trade_id, direction, open_price, quantity, instrument in rows:
        fields, ticker = quote_for(request, instrument)
        pnl = None
        if ticker is not None and quantity is not None:
            pnl = unrealized_pnl(direction, open_price, quantity, ticker.price)
        items.append(
            UnrealizedPnl.model_validate(
                {
                    **fields,
                    "trade_id": trade_id,
                    "quantity": quantity,
                    "price": ticker.price if ticker else None,
                    "price_time": ticker.time if ticker else None,
                    "unrealized_pnl": pnl,
                }
            )
        )
    return UnrealizedPnlList(items=items)


@router.get("/instruments/{instrument_id}/price", responses=error_responses(404, 502, 503))
def read_instrument_price(instrument_id: UUID, request: Request) -> PriceResponse:
    """The last traded price and best bid and ask on the public price source."""
    market_data: MarketData = request.app.state.market_data
    with database_session(request.app.state.session_factory) as db:
        instrument = db.get(Instrument, instrument_id)
    if instrument is None:
        raise ApiError(404, "instrument_not_found", "There is no such instrument")
    resolved = resolve_instrument(request, instrument)

    quote: dict[str, Any] = {"price": None, "bid": None, "ask": None, "time": None}
    if resolved.mapping.product_id is not None:
        try:
            ticker = market_data.ticker(resolved)
        except MarketDataError as error:
            raise unavailable(error) from None
        quote = {"price": ticker.price, "bid": ticker.bid, "ask": ticker.ask, "time": ticker.time}
    return PriceResponse.model_validate(
        {**match_fields(resolved, market_data.source.name), **quote}
    )
