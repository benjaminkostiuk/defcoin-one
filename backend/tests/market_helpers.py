"""Fake price sources and their products, so no test reaches the network."""

from datetime import UTC, datetime
from decimal import Decimal

from app.marketdata.base import Candle, Interval, MarketDataError, MarketType, Product, Ticker

NOW = datetime(2026, 1, 5, 18, 0, tzinfo=UTC)


def product(
    product_id: str,
    base: str,
    market_type: MarketType = "spot",
    *,
    price: str | None = "100",
    online: bool = True,
    quote: str = "USD",
    increment: str = "0.01",
) -> Product:
    return Product(
        product_id=product_id,
        market_type=market_type,
        base=base,
        quote=quote,
        online=online,
        price=Decimal(price) if price is not None else None,
        price_increment=Decimal(increment),
    )


CATALOG = [
    product("BTC-USD", "BTC", price="46700"),
    product("BIP-20DEC30-CDE", "BTC", "perp", price="46710", increment="5"),
    product("ETH-USD", "ETH", price="1440"),
    # The Aragon token, which shares its ticker with a real-world asset on other exchanges.
    product("ANT-USD", "ANT", price="1.2", online=False),
    product("PEPE-USD", "PEPE", price="0.0036", increment="0.0000001"),
    product("SOL-EUR", "SOL", quote="EUR"),
]
BINANCE_CATALOG = [
    product("BTCUSDT", "BTC", "perp", price="46705", quote="USDT", increment="0.10"),
    product("1000PEPEUSDT", "1000PEPE", "perp", price="3.6", quote="USDT", increment="0.0000001"),
]


class FakeSource:
    def __init__(self, catalog: list[Product] | None = None, name: str = "Coinbase") -> None:
        self.name = name
        self.products = CATALOG if catalog is None else catalog
        self.fails = False
        self.catalog_calls = 0
        self.candle_calls: list[tuple[str, Interval, datetime, datetime]] = []
        self.ticker_calls: list[str] = []

    def close(self) -> None:
        pass

    def catalog(self) -> list[Product]:
        self.catalog_calls += 1
        if self.fails:
            raise MarketDataError("The price source answered 503")
        return self.products

    def ticker(self, product_id: str) -> Ticker:
        self.ticker_calls.append(product_id)
        if self.fails:
            raise MarketDataError("The price source answered 503")
        return Ticker(Decimal("46705.5"), Decimal("46705"), Decimal("46706"), NOW)

    def candles(
        self, product_id: str, interval: Interval, start: datetime, end: datetime
    ) -> list[Candle]:
        self.candle_calls.append((product_id, interval, start, end))
        if self.fails:
            raise MarketDataError("The price source answered 503")
        return [
            Candle(start, Decimal(100), Decimal(110), Decimal(95), Decimal(105), Decimal(7)),
        ]
