from dataclasses import dataclass
from datetime import datetime
from decimal import Decimal
from typing import Literal, Protocol

Interval = Literal["1m", "5m", "15m", "1h", "4h", "1d"]
MarketType = Literal["spot", "perp"]

INTERVALS: tuple[Interval, ...] = ("1m", "5m", "15m", "1h", "4h", "1d")
INTERVAL_SECONDS: dict[Interval, int] = {
    "1m": 60,
    "5m": 300,
    "15m": 900,
    "1h": 3600,
    "4h": 14400,
    "1d": 86400,
}


class MarketDataError(Exception):
    """The price source could not be reached, refused, or answered nonsense.

    The message carries no address, so it is safe to log and to show.
    """


@dataclass(frozen=True)
class Product:
    """One thing the source lists that has a price."""

    product_id: str
    market_type: MarketType
    # The asset it prices, as the source names it: BTC for BTC-USD and for a BTC perpetual.
    base: str
    quote: str
    # Open for trading now, so its price is live.
    online: bool
    price: Decimal | None
    # The smallest price step, which says how many decimal places a chart should show.
    price_increment: Decimal | None


@dataclass(frozen=True)
class Candle:
    start: datetime
    open: Decimal
    high: Decimal
    low: Decimal
    close: Decimal
    # In the source's own unit: coins, except contracts for a Coinbase perpetual.
    volume: Decimal


@dataclass(frozen=True)
class Ticker:
    price: Decimal
    bid: Decimal | None
    ask: Decimal | None
    time: datetime | None


class MarketDataSource(Protocol):
    name: str

    def close(self) -> None: ...

    def catalog(self) -> list[Product]:
        """Every product the source lists, live or not."""
        ...

    def ticker(self, product_id: str) -> Ticker: ...

    def candles(
        self, product_id: str, interval: Interval, start: datetime, end: datetime
    ) -> list[Candle]:
        """Oldest first, from `start` up to but not including `end`. Quiet periods have none."""
        ...
