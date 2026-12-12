"""Choosing the source's product for an instrument. Pure, so every case can be tested."""

from collections.abc import Iterable
from dataclasses import dataclass
from decimal import Decimal

from app.marketdata.base import MarketType, Product

# A tradable crypto market of each kind. Anything else, such as a real-world asset, has no
# match: the source may list an unrelated coin under the same ticker.
PERP_CONTRACT_TYPES = frozenset({"perpetual_future"})
SPOT_CONTRACT_TYPES = frozenset({"spot"})

# Binance prices its perpetuals in a dollar stablecoin, which stands in for the dollar.
BINANCE_QUOTE = "USDT"
DOLLARS = frozenset({"USD", "USDC", "USDT"})
# Binance lists some cheap coins per this many units, as 1000PEPE does.
BINANCE_BUNDLES = (1000, 1_000_000)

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


def providers_for(contract_type: str) -> tuple[str, ...]:
    """The price sources to try, best first."""
    if contract_type in PERP_CONTRACT_TYPES:
        # Binance's perpetuals are the deeper market.
        return ("binance", "coinbase")
    if contract_type in SPOT_CONTRACT_TYPES:
        return ("coinbase",)
    return ()


def unchartable(contract_type: str) -> str:
    return f"No chart for contract type {contract_type}"


def quotes_in(provider: str, quote: str, settle_asset: str) -> bool:
    """Whether the source's price is in the money the instrument settles in."""
    if provider == "binance":
        return quote == BINANCE_QUOTE and settle_asset in DOLLARS
    return quote == settle_asset


def find_product(
    catalog: Iterable[Product],
    *,
    provider: str,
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
        return no_match(unchartable(contract_type))

    ticker, multiplier = ALIASES.get(exchange, {}).get(base_asset, (base_asset, Decimal(1)))
    names = [(ticker, multiplier)]
    if provider == "binance":
        names += [(f"{size}{ticker}", multiplier / size) for size in BINANCE_BUNDLES]
    live = sorted(
        (
            product
            for product in catalog
            if product.online and quotes_in(provider, product.quote, settle_asset)
        ),
        key=lambda product: product.product_id,
    )
    for name, factor in names:
        for market_type in order:
            for product in live:
                # Compared as whole fields, never as parts of a product ID.
                if product.base == name and product.market_type == market_type:
                    return Match(product, factor)
    return no_match(f"No live {settle_asset} product for {ticker}")


def price_agrees(
    source_price: Decimal | None, reference: Decimal | None, multiplier: Decimal
) -> bool:
    """Whether the source's price is plausibly the instrument's. Unknown prices pass."""
    if source_price is None or reference is None or source_price <= 0 or reference <= 0:
        return True
    ratio = source_price * multiplier / reference
    return 1 / PRICE_FACTOR <= ratio <= PRICE_FACTOR
