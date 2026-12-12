"""Coinbase's public market data. No account or key; the host is fixed here."""

import logging
import time
from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from decimal import Decimal, InvalidOperation
from typing import Any

import httpx

from app.marketdata.base import (
    INTERVAL_SECONDS,
    Candle,
    Interval,
    MarketDataError,
    MarketType,
    Product,
    Ticker,
)

logger = logging.getLogger(__name__)

BASE_URL = "https://api.coinbase.com/api/v3/brokerage/market"
GRANULARITY: dict[Interval, str] = {
    "1m": "ONE_MINUTE",
    "5m": "FIVE_MINUTE",
    "15m": "FIFTEEN_MINUTE",
    "1h": "ONE_HOUR",
    "4h": "FOUR_HOUR",
    "1d": "ONE_DAY",
}
# Coinbase refuses 350 or more candles in one request.
CANDLES_PER_REQUEST = 300
PAGE_SIZE = 1000
PRODUCT_TYPES = ("SPOT", "FUTURE")
RETRY_STATUSES = frozenset({429, 500, 502, 503, 504})
RETRY_DELAY_SECONDS = 0.5


def decimal(value: Any) -> Decimal:
    try:
        return Decimal(str(value))
    except InvalidOperation:
        raise MarketDataError("The price source sent a value that is not a number") from None


def optional_decimal(value: Any) -> Decimal | None:
    return decimal(value) if value not in (None, "") else None


def parse_product(raw: dict[str, Any]) -> Product | None:
    """A listed product, or None for a kind we do not chart."""
    details = raw.get("future_product_details") or {}
    market_type: MarketType
    if raw["product_type"] == "SPOT":
        market_type, base = "spot", raw["base_currency_id"]
        live = raw.get("status") == "online"
    elif raw["product_type"] == "FUTURE" and details.get("funding_interval"):
        # Only futures that pay funding are perpetual. The rest expire.
        # Stocks, metals and energy have no crypto price to compare with.
        if details.get("non_crypto"):
            return None
        market_type, base = "perp", details["contract_root_unit"]
        expiry = details.get("contract_expiry")
        live = expiry is not None and datetime.fromisoformat(expiry) > datetime.now(UTC)
    else:
        return None
    live = live and not (raw.get("trading_disabled") or raw.get("is_disabled"))
    return Product(
        product_id=raw["product_id"],
        market_type=market_type,
        base=base,
        quote=raw["quote_currency_id"],
        online=bool(live) and not raw.get("view_only"),
        price=optional_decimal(raw.get("price")),
        price_increment=optional_decimal(raw.get("quote_increment")),
    )


class CoinbaseSource:
    name = "Coinbase"

    def __init__(
        self,
        client: httpx.Client | None = None,
        sleep: Callable[[float], None] = time.sleep,
    ) -> None:
        self.client = client or httpx.Client(
            base_url=BASE_URL,
            timeout=httpx.Timeout(10, connect=5),
            headers={"Accept": "application/json", "User-Agent": "trade-journal"},
        )
        self.sleep = sleep

    def close(self) -> None:
        self.client.close()

    def get(self, path: str, **params: Any) -> dict[str, Any]:
        for attempt in (1, 2):
            try:
                response = self.client.get(path, params=params)
            except httpx.TransportError as error:
                # The library's message can quote the address.
                reason = type(error).__name__
                if attempt == 2:
                    raise MarketDataError(f"The price source did not answer ({reason})") from None
            else:
                if response.status_code not in RETRY_STATUSES or attempt == 2:
                    break
            self.sleep(RETRY_DELAY_SECONDS)
        if response.status_code != 200:
            logger.warning("Price source answered %s for %s", response.status_code, path)
            raise MarketDataError(f"The price source answered {response.status_code}")
        try:
            body = response.json()
        except ValueError:
            raise MarketDataError("The price source did not send JSON") from None
        if not isinstance(body, dict):
            raise MarketDataError("The price source sent an unexpected answer")
        return body

    def catalog(self) -> list[Product]:
        products: list[Product] = []
        try:
            for product_type in PRODUCT_TYPES:
                offset = 0
                while True:
                    page = self.get(
                        "/products", product_type=product_type, limit=PAGE_SIZE, offset=offset
                    )
                    raw = page["products"]
                    products.extend(
                        product for item in raw if (product := parse_product(item)) is not None
                    )
                    offset += len(raw)
                    if not raw or offset >= int(page.get("num_products", 0)):
                        break
        except KeyError, TypeError, ValueError:
            raise MarketDataError("The price source sent an unexpected answer") from None
        return products

    def ticker(self, product_id: str) -> Ticker:
        body = self.get(f"/products/{product_id}/ticker", limit=1)
        try:
            trades = body["trades"]
            if not trades:
                raise MarketDataError("The product has not traded")
            last = trades[0]
            return Ticker(
                price=decimal(last["price"]),
                bid=optional_decimal(body.get("best_bid")),
                ask=optional_decimal(body.get("best_ask")),
                time=datetime.fromisoformat(last["time"]) if last.get("time") else None,
            )
        except KeyError, TypeError, ValueError:
            raise MarketDataError("The price source sent an unexpected answer") from None

    def candles(
        self, product_id: str, interval: Interval, start: datetime, end: datetime
    ) -> list[Candle]:
        step = INTERVAL_SECONDS[interval]
        found: dict[datetime, Candle] = {}
        # Candles sit on multiples of their size since the epoch, so this lands on the
        # first one that can overlap the range.
        window_start = int(start.timestamp()) // step * step
        while window_start < end.timestamp():
            window_end = window_start + CANDLES_PER_REQUEST * step
            body = self.get(
                f"/products/{product_id}/candles",
                start=window_start,
                end=window_end,
                granularity=GRANULARITY[interval],
            )
            try:
                for raw in body["candles"]:
                    candle_start = datetime.fromtimestamp(int(raw["start"]), UTC)
                    # Coinbase may send candles outside what was asked for. One that began
                    # before `start` still covers it.
                    if candle_start + timedelta(seconds=step) > start and candle_start < end:
                        found[candle_start] = Candle(
                            start=candle_start,
                            open=decimal(raw["open"]),
                            high=decimal(raw["high"]),
                            low=decimal(raw["low"]),
                            close=decimal(raw["close"]),
                            volume=decimal(raw["volume"]),
                        )
            except KeyError, TypeError, ValueError:
                raise MarketDataError("The price source sent an unexpected answer") from None
            window_start = window_end
        return sorted(found.values(), key=lambda candle: candle.start)
