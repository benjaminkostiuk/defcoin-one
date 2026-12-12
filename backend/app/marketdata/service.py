from collections.abc import Callable, Mapping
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
    MarketDataError,
    MarketDataSource,
    Product,
    Ticker,
)
from app.marketdata.cache import TtlCache
from app.marketdata.resolver import (
    find_product,
    price_agrees,
    providers_for,
    quotes_in,
    unchartable,
)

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
    # The price source's name, as shown to the user.
    source: str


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
    """Finds a price source's product for an instrument and reads prices from it.

    Nothing from a source is stored, apart from which product each instrument maps to.
    """

    def __init__(
        self,
        sources: Mapping[str, MarketDataSource],
        cache: TtlCache | None = None,
        clock: Callable[[], datetime] = lambda: datetime.now(UTC),
    ) -> None:
        self.sources = sources
        self.cache = cache or TtlCache()
        self.clock = clock

    def close(self) -> None:
        for source in self.sources.values():
            source.close()

    def source(self, provider: str) -> MarketDataSource:
        found = self.sources.get(provider)
        if found is None:
            raise MarketDataError(f"No price source is called {provider}")
        return found

    def catalog(self, provider: str) -> list[Product]:
        return self.cache.get_or_load(
            ("catalog", provider), CATALOG_SECONDS, self.source(provider).catalog
        )

    def product(self, provider: str, product_id: str | None) -> Product | None:
        return next((p for p in self.catalog(provider) if p.product_id == product_id), None)

    def resolved(self, mapping: InstrumentMarketData, product: Product | None) -> Resolved:
        return Resolved(mapping, product, self.source(mapping.provider).name)

    def resolve(self, db: Session, instrument: Instrument, *, rematch: bool = False) -> Resolved:
        """The stored match, or a new one worked out and stored. Raises MarketDataError.

        `rematch` works it out again unless it was set by hand. A source that fails leaves
        the stored match as it was.
        """
        stored = db.get(InstrumentMarketData, instrument.id)
        if stored is not None and (stored.match_source == "manual" or not rematch):
            if stored.match_source == "none":
                if self.clock() - stored.verified_at < RETRY_NO_MATCH:
                    return self.resolved(stored, None)
            else:
                product = self.product(stored.provider, stored.product_id)
                if stored.match_source == "manual" or (product is not None and product.online):
                    return self.resolved(stored, product)
        return self.match(db, instrument)

    def match(self, db: Session, instrument: Instrument) -> Resolved:
        """Take the first source, best first, that lists the instrument's market.

        A source that cannot be asked is an error, not a reason to try the next one.
        """
        providers = providers_for(instrument.contract_type)
        reference = last_fill_price(db, instrument) if providers else None
        provider, product, multiplier = "coinbase", None, Decimal(1)
        reason: str | None = unchartable(instrument.contract_type)
        for provider in providers:
            match = find_product(
                self.catalog(provider),
                provider=provider,
                exchange=instrument.exchange,
                contract_type=instrument.contract_type,
                base_asset=instrument.base_asset,
                settle_asset=instrument.settle_asset,
            )
            product, multiplier, reason = match.product, match.multiplier, match.reason
            if product is not None and not price_agrees(product.price, reference, multiplier):
                reason = (
                    f"{product.product_id} trades at a very different price: not the same asset"
                )
                product = None
            if product is not None:
                break
        values = {
            "provider": provider,
            "product_id": product.product_id if product else None,
            "market_type": product.market_type if product else None,
            "price_multiplier": multiplier,
            "match_source": "auto" if product else "none",
            "reason": None if product else reason,
            "verified_at": self.clock(),
        }
        row = store_match(db, instrument.id, values, replace_manual=False)
        # A match set by hand meanwhile wins, and may be another source's.
        return self.resolved(
            row, self.product(row.provider, row.product_id) if row.product_id else None
        )

    def map_manually(
        self,
        db: Session,
        instrument: Instrument,
        product_id: str,
        multiplier: Decimal = Decimal(1),
        *,
        provider: str = "coinbase",
        force: bool = False,
    ) -> InstrumentMarketData:
        """Choose the product by hand. The resolver never replaces it. Raises MappingRefused."""
        source = self.source(provider)
        product = self.product(provider, product_id)
        if product is None:
            raise MappingRefused(
                f"{product_id} is not a spot or perpetual product listed on {source.name}"
            )
        if multiplier <= 0:
            raise MappingRefused("The multiplier must be above zero")
        if not force:
            if not product.online:
                raise MappingRefused(f"{product_id} is not open for trading")
            if not quotes_in(provider, product.quote, instrument.settle_asset):
                raise MappingRefused(f"{product_id} is priced in {product.quote}")
            if not price_agrees(product.price, last_fill_price(db, instrument), multiplier):
                raise MappingRefused(f"{product_id} trades at a very different price")
        return store_match(
            db,
            instrument.id,
            {
                "provider": provider,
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
        provider, product_id = resolved.mapping.provider, resolved.mapping.product_id
        assert product_id is not None  # noqa: S101 (callers check for a match first)
        settled = end + timedelta(seconds=INTERVAL_SECONDS[interval]) <= self.clock()
        candles = self.cache.get_or_load(
            ("candles", provider, product_id, interval, start, end),
            CLOSED_CANDLE_SECONDS if settled else LIVE_CANDLE_SECONDS,
            lambda: self.source(provider).candles(product_id, interval, start, end),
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
        provider, product_id = resolved.mapping.provider, resolved.mapping.product_id
        assert product_id is not None  # noqa: S101 (callers check for a match first)
        ticker = self.cache.get_or_load(
            ("ticker", provider, product_id),
            TICKER_SECONDS,
            lambda: self.source(provider).ticker(product_id),
        )
        multiplier: Decimal = resolved.mapping.price_multiplier
        return replace(
            ticker,
            price=ticker.price * multiplier,
            bid=ticker.bid * multiplier if ticker.bid is not None else None,
            ask=ticker.ask * multiplier if ticker.ask is not None else None,
        )
