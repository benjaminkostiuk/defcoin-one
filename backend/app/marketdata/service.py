from collections.abc import Callable
from dataclasses import dataclass, replace
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from typing import Any
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert
from sqlalchemy.orm import Session

from app.db.models import Fill, Instrument, InstrumentMarketData
from app.marketdata.base import (
    INTERVAL_SECONDS,
    Candle,
    Interval,
    MarketDataSource,
    Product,
    Ticker,
)
from app.marketdata.cache import TtlCache
from app.marketdata.resolver import PROVIDER, find_product, price_agrees

CATALOG_SECONDS = 3600
TICKER_SECONDS = 2
# Candles that can still change, and ones that cannot.
LIVE_CANDLE_SECONDS = 30
CLOSED_CANDLE_SECONDS = 3600
# A market with no match is looked for again after this long, in case it has been listed.
RETRY_NO_MATCH = timedelta(days=1)


class MappingRefused(Exception):
    """A match chosen by hand that cannot be used. The message says why."""


@dataclass(frozen=True)
class Resolved:
    """What draws an instrument's chart, with the source's own details when it has them."""

    mapping: InstrumentMarketData
    product: Product | None


def last_fill_price(db: Session, instrument: Instrument) -> Decimal | None:
    """What the market last traded at for us, to tell a wrong product from the right one."""
    return db.scalar(
        select(Fill.price)
        .where(Fill.instrument_id == instrument.id)
        .order_by(Fill.executed_at.desc())
        .limit(1)
    )


def store_match(
    db: Session, instrument_id: UUID, values: dict[str, Any], *, replace_manual: bool
) -> InstrumentMarketData:
    """Save a match and return the row as stored."""
    statement = insert(InstrumentMarketData).values(instrument_id=instrument_id, **values)
    # Two requests can get here together, and a match set by hand must survive both.
    db.execute(
        statement.on_conflict_do_update(
            index_elements=[InstrumentMarketData.instrument_id],
            set_=values,
            where=None if replace_manual else InstrumentMarketData.match_source != "manual",
        )
    )
    db.commit()
    return db.scalars(
        select(InstrumentMarketData)
        .where(InstrumentMarketData.instrument_id == instrument_id)
        .execution_options(populate_existing=True)
    ).one()


class MarketData:
    """Finds the source's product for an instrument and reads prices from it.

    Nothing from the source is stored, apart from which product each instrument maps to.
    """

    def __init__(
        self,
        source: MarketDataSource,
        cache: TtlCache | None = None,
        clock: Callable[[], datetime] = lambda: datetime.now(UTC),
    ) -> None:
        self.source = source
        self.cache = cache or TtlCache()
        self.clock = clock

    def catalog(self) -> list[Product]:
        return self.cache.get_or_load("catalog", CATALOG_SECONDS, self.source.catalog)

    def resolve(self, db: Session, instrument: Instrument) -> Resolved:
        """The stored match, or a new one worked out and stored. Raises MarketDataError."""
        by_id = {product.product_id: product for product in self.catalog()}
        stored = db.get(InstrumentMarketData, instrument.id)
        if stored is not None:
            product = by_id.get(stored.product_id) if stored.product_id else None
            if stored.match_source == "manual":
                return Resolved(stored, product)
            if stored.match_source == "auto" and product is not None and product.online:
                return Resolved(stored, product)
            if stored.match_source == "none" and self.clock() - stored.verified_at < RETRY_NO_MATCH:
                return Resolved(stored, None)

        match = find_product(
            by_id.values(),
            exchange=instrument.exchange,
            contract_type=instrument.contract_type,
            base_asset=instrument.base_asset,
            settle_asset=instrument.settle_asset,
        )
        product, reason = match.product, match.reason
        if product is not None:
            if not price_agrees(product.price, last_fill_price(db, instrument), match.multiplier):
                reason = (
                    f"{product.product_id} trades at a very different price: not the same asset"
                )
                product = None
        values = {
            "provider": PROVIDER,
            "product_id": product.product_id if product else None,
            "market_type": product.market_type if product else None,
            "price_multiplier": match.multiplier,
            "match_source": "auto" if product else "none",
            "reason": None if product else reason,
            "verified_at": self.clock(),
        }
        row = store_match(db, instrument.id, values, replace_manual=False)
        return Resolved(row, by_id.get(row.product_id) if row.product_id else None)

    def map_manually(
        self,
        db: Session,
        instrument: Instrument,
        product_id: str,
        multiplier: Decimal = Decimal(1),
        *,
        force: bool = False,
    ) -> InstrumentMarketData:
        """Choose the product by hand. The resolver never replaces it. Raises MappingRefused."""
        product = next((p for p in self.catalog() if p.product_id == product_id), None)
        if product is None:
            raise MappingRefused(f"{product_id} is not a spot or perpetual product listed")
        if multiplier <= 0:
            raise MappingRefused("The multiplier must be above zero")
        if not force:
            if not product.online:
                raise MappingRefused(f"{product_id} is not open for trading")
            if product.quote != instrument.settle_asset:
                raise MappingRefused(f"{product_id} is priced in {product.quote}")
            if not price_agrees(product.price, last_fill_price(db, instrument), multiplier):
                raise MappingRefused(f"{product_id} trades at a very different price")
        return store_match(
            db,
            instrument.id,
            {
                "provider": PROVIDER,
                "product_id": product.product_id,
                "market_type": product.market_type,
                "price_multiplier": multiplier,
                "match_source": "manual",
                "reason": None,
                "verified_at": self.clock(),
            },
            replace_manual=True,
        )

    def candles(
        self, resolved: Resolved, interval: Interval, start: datetime, end: datetime
    ) -> list[Candle]:
        """Oldest first, with prices in the instrument's terms."""
        product_id = resolved.mapping.product_id
        assert product_id is not None  # noqa: S101 (callers check for a match first)
        settled = end + timedelta(seconds=INTERVAL_SECONDS[interval]) <= self.clock()
        candles = self.cache.get_or_load(
            ("candles", product_id, interval, start, end),
            CLOSED_CANDLE_SECONDS if settled else LIVE_CANDLE_SECONDS,
            lambda: self.source.candles(product_id, interval, start, end),
        )
        multiplier = resolved.mapping.price_multiplier
        if multiplier == 1:
            return candles
        return [
            replace(
                candle,
                open=candle.open * multiplier,
                high=candle.high * multiplier,
                low=candle.low * multiplier,
                close=candle.close * multiplier,
            )
            for candle in candles
        ]

    def ticker(self, resolved: Resolved) -> Ticker:
        product_id = resolved.mapping.product_id
        assert product_id is not None  # noqa: S101 (callers check for a match first)
        ticker = self.cache.get_or_load(
            ("ticker", product_id), TICKER_SECONDS, lambda: self.source.ticker(product_id)
        )
        multiplier: Decimal = resolved.mapping.price_multiplier
        return replace(
            ticker,
            price=ticker.price * multiplier,
            bid=ticker.bid * multiplier if ticker.bid is not None else None,
            ask=ticker.ask * multiplier if ticker.ask is not None else None,
        )
