"""Binance's public USDⓈ-M futures market data. No account or key; the host is fixed here."""

import time
from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from typing import Any

import httpx

from app.marketdata.base import (
    INTERVAL_SECONDS,
    Candle,
    Interval,
    MarketDataError,
    Product,
    Ticker,
)
from app.marketdata.http import create_client, decimal, get_json, optional_decimal

BASE_URL = "https://fapi.binance.com"
# The most one request can ask for. Our intervals are named as Binance names them.
CANDLES_PER_REQUEST = 1500
# Not 429: asking again after it earns a ban (418) of minutes to days.
RETRY_STATUSES = frozenset({500, 502, 503, 504})


def milliseconds(value: Any) -> datetime:
    return datetime.fromtimestamp(int(value) / 1000, UTC)


def parse_product(raw: dict[str, Any], price: Decimal | None) -> Product | None:
    """A crypto perpetual, or None for anything else.

    Binance also lists dated futures, indexes, and perpetuals on stocks and commodities. A
    stock can share a ticker with an unrelated coin.
    """
    if raw["contractType"] != "PERPETUAL" or raw["underlyingType"] != "COIN":
        return None
    tick = next(
        (item["tickSize"] for item in raw["filters"] if item["filterType"] == "PRICE_FILTER"),
        None,
    )
    return Product(
        product_id=raw["symbol"],
        market_type="perp",
        base=raw["baseAsset"],
        quote=raw["quoteAsset"],
        online=raw["status"] == "TRADING",
        price=price,
        price_increment=optional_decimal(tick),
    )


class BinanceSource:
    name = "Binance"

    def __init__(
        self,
        client: httpx.Client | None = None,
        sleep: Callable[[float], None] = time.sleep,
    ) -> None:
        self.client = client or create_client(BASE_URL)
        self.sleep = sleep

    def close(self) -> None:
        self.client.close()

    def get(self, path: str, **params: Any) -> Any:
        return get_json(self.client, path, params, retry_statuses=RETRY_STATUSES, sleep=self.sleep)

    def catalog(self) -> list[Product]:
        info = self.get("/fapi/v1/exchangeInfo")
        # The symbol list has no prices, which the check against a fill's price needs.
        prices = self.get("/fapi/v2/ticker/price")
        try:
            last = {item["symbol"]: decimal(item["price"]) for item in prices}
            return [
                product
                for raw in info["symbols"]
                if (product := parse_product(raw, last.get(raw["symbol"]))) is not None
            ]
        except KeyError, TypeError, ValueError:
            raise MarketDataError("The price source sent an unexpected answer") from None

    def ticker(self, product_id: str) -> Ticker:
        last = self.get("/fapi/v2/ticker/price", symbol=product_id)
        book = self.get("/fapi/v1/ticker/bookTicker", symbol=product_id)
        try:
            return Ticker(
                price=decimal(last["price"]),
                bid=optional_decimal(book.get("bidPrice")),
                ask=optional_decimal(book.get("askPrice")),
                time=milliseconds(last["time"]) if last.get("time") else None,
            )
        except AttributeError, KeyError, TypeError, ValueError:
            raise MarketDataError("The price source sent an unexpected answer") from None

    def candles(
        self, product_id: str, interval: Interval, start: datetime, end: datetime
    ) -> list[Candle]:
        step = INTERVAL_SECONDS[interval]
        found: list[Candle] = []
        # Candles sit on multiples of their size since the epoch, so this lands on the
        # first one that can overlap the range.
        next_open = int(start.timestamp()) // step * step
        # Binance includes a candle that opens at `endTime`; `end` is not included.
        last_millisecond = int(end.timestamp() * 1000) - 1
        while next_open < end.timestamp():
            # As few as will do: a request's weight grows with its limit.
            wanted = int((end.timestamp() - next_open - 1) // step) + 1
            limit = min(wanted, CANDLES_PER_REQUEST)
            rows = self.get(
                "/fapi/v1/klines",
                symbol=product_id,
                interval=interval,
                startTime=next_open * 1000,
                endTime=last_millisecond,
                limit=limit,
            )
            try:
                page = [
                    Candle(
                        start=milliseconds(row[0]),
                        open=decimal(row[1]),
                        high=decimal(row[2]),
                        low=decimal(row[3]),
                        close=decimal(row[4]),
                        volume=decimal(row[5]),
                    )
                    for row in rows
                ]
            except IndexError, KeyError, TypeError, ValueError:
                raise MarketDataError("The price source sent an unexpected answer") from None
            found.extend(
                candle
                for candle in page
                if candle.start + timedelta(seconds=step) > start and candle.start < end
            )
            # A short page is the end of what there is.
            if len(page) < limit:
                break
            following = int(page[-1].start.timestamp()) + step
            if following <= next_open:
                raise MarketDataError("The price source sent an unexpected answer")
            next_open = following
        return found
