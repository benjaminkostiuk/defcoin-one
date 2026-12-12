"""Choosing the source's product for an instrument. Pure, so every case can be tested."""

from collections.abc import Iterable
from dataclasses import dataclass
from decimal import Decimal

from app.marketdata.base import MarketType, Product

PROVIDER = "coinbase"

# A tradable crypto market of each kind. Anything else, such as a real-world asset, has no
# match: the source may list an unrelated coin under the same ticker.
PERP_CONTRACT_TYPES = frozenset({"perpetual_future"})
SPOT_CONTRACT_TYPES = frozenset({"spot"})

# How an exchange names an asset that the source names another way: (ticker, multiplier). The
# multiplier turns the source's price into the exchange's.
ALIASES: dict[str, dict[str, tuple[str, Decimal]]] = {
    "kraken_spot": {"XBT": ("BTC", Decimal(1))},
    # Hyperliquid quotes these per 1,000 units.
    "hyperliquid": {
        name: (name[1:], Decimal(1000))
        for name in ("kPEPE", "kBONK", "kSHIB", "kFLOKI", "kLUNC", "kDOGS", "kNEIRO")
    },
}

# A price this many times above or below the last fill's means a different asset. Wide,
# because the last fill can be old.
PRICE_FACTOR = Decimal(3)


@dataclass(frozen=True)
class Match:
    product: Product | None
    multiplier: Decimal
    # Why there is no product.
    reason: str | None = None


def no_match(reason: str) -> Match:
    return Match(None, Decimal(1), reason)


def find_product(
    catalog: Iterable[Product],
    *,
    exchange: str,
    contract_type: str,
    base_asset: str,
    settle_asset: str,
) -> Match:
    """A perpetual wants the source's perpetual, else its spot market. Spot wants spot."""
    order: tuple[MarketType, ...]
    if contract_type in PERP_CONTRACT_TYPES:
        order = ("perp", "spot")
    elif contract_type in SPOT_CONTRACT_TYPES:
        order = ("spot",)
    else:
        return no_match(f"No chart for contract type {contract_type}")

    ticker, multiplier = ALIASES.get(exchange, {}).get(base_asset, (base_asset, Decimal(1)))
    live = sorted(
        (
            product
            for product in catalog
            # Compared as whole fields, never as parts of a product ID.
            if product.online and product.base == ticker and product.quote == settle_asset
        ),
        key=lambda product: product.product_id,
    )
    for market_type in order:
        for product in live:
            if product.market_type == market_type:
                return Match(product, multiplier)
    return no_match(f"No live {settle_asset} product for {ticker}")


def price_agrees(
    source_price: Decimal | None, reference: Decimal | None, multiplier: Decimal
) -> bool:
    """Whether the source's price is plausibly the instrument's. Unknown prices pass."""
    if source_price is None or reference is None or source_price <= 0 or reference <= 0:
        return True
    ratio = source_price * multiplier / reference
    return 1 / PRICE_FACTOR <= ratio <= PRICE_FACTOR
