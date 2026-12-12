"""Choosing the price source's product for an instrument."""

from decimal import Decimal

import pytest

from app.marketdata.cache import TtlCache
from app.marketdata.resolver import find_product, price_agrees, providers_for
from tests.market_helpers import BINANCE_CATALOG, CATALOG, product


@pytest.mark.parametrize(
    ("exchange", "contract_type", "base_asset", "expected", "multiplier", "reason"),
    [
        # A perpetual prefers the source's perpetual.
        ("variational", "perpetual_future", "BTC", "BIP-20DEC30-CDE", 1, None),
        # With none, the spot market stands in.
        ("variational", "perpetual_future", "ETH", "ETH-USD", 1, None),
        # A spot market never takes a perpetual.
        ("kraken_spot", "spot", "BTC", "BTC-USD", 1, None),
        # The exchange's name for the asset is not the source's.
        ("kraken_spot", "spot", "XBT", "BTC-USD", 1, None),
        ("hyperliquid", "perpetual_future", "kPEPE", "PEPE-USD", 1000, None),
        # A real-world asset must not take the crypto that shares its ticker.
        ("variational", "perpetual_rwa_future", "ANT", None, 1, "No chart for contract type"),
        ("variational", "perpetual_rwa_future", "BTC", None, 1, "No chart for contract type"),
        ("variational", "something_new", "BTC", None, 1, "No chart for contract type"),
        # Delisted, unlisted and wrongly quoted products do not count.
        ("variational", "perpetual_future", "ANT", None, 1, "No live USD product for ANT"),
        ("variational", "perpetual_future", "DOGE", None, 1, "No live USD product for DOGE"),
        ("variational", "perpetual_future", "SOL", None, 1, "No live USD product for SOL"),
        # The ticker must match whole, not as a prefix of a product ID.
        ("variational", "perpetual_future", "BT", None, 1, "No live USD product for BT"),
    ],
)
def test_find_product(
    exchange: str,
    contract_type: str,
    base_asset: str,
    expected: str | None,
    multiplier: int,
    reason: str | None,
) -> None:
    match = find_product(
        CATALOG,
        provider="coinbase",
        exchange=exchange,
        contract_type=contract_type,
        base_asset=base_asset,
        settle_asset="USD",
    )

    assert (match.product.product_id if match.product else None) == expected
    assert match.multiplier == multiplier
    assert (match.reason or "").startswith(reason or "")
    assert (match.reason is None) == (expected is not None)


def test_a_spot_market_wants_a_product_with_its_own_settle_asset() -> None:
    catalog = [product("BTC-EUR", "BTC", quote="EUR"), product("BTC-USD", "BTC")]

    match = find_product(
        catalog,
        provider="coinbase",
        exchange="kraken_spot",
        contract_type="spot",
        base_asset="BTC",
        settle_asset="EUR",
    )

    assert match.product is not None and match.product.product_id == "BTC-EUR"


@pytest.mark.parametrize(
    ("contract_type", "providers"),
    [
        ("perpetual_future", ("binance", "coinbase")),
        ("spot", ("coinbase",)),
        ("perpetual_rwa_future", ()),
    ],
)
def test_providers_for(contract_type: str, providers: tuple[str, ...]) -> None:
    assert providers_for(contract_type) == providers


@pytest.mark.parametrize(
    ("exchange", "contract_type", "base_asset", "settle_asset", "expected", "multiplier"),
    [
        # USDT stands in for the dollar, however the instrument names it.
        ("variational", "perpetual_future", "BTC", "USD", "BTCUSDT", "1"),
        ("hyperliquid", "perpetual_future", "BTC", "USDC", "BTCUSDT", "1"),
        ("variational", "perpetual_future", "BTC", "EUR", None, "1"),
        # Listed per 1,000: a single coin is a thousandth of that price.
        ("variational", "perpetual_future", "PEPE", "USD", "1000PEPEUSDT", "0.001"),
        # Both sides quote per 1,000.
        ("hyperliquid", "perpetual_future", "kPEPE", "USDC", "1000PEPEUSDT", "1"),
        ("variational", "perpetual_future", "ETH", "USD", None, "1"),
        # A perpetual is no chart for a spot market.
        ("kraken_spot", "spot", "BTC", "USD", None, "1"),
    ],
)
def test_find_a_binance_product(
    exchange: str,
    contract_type: str,
    base_asset: str,
    settle_asset: str,
    expected: str | None,
    multiplier: str,
) -> None:
    match = find_product(
        BINANCE_CATALOG,
        provider="binance",
        exchange=exchange,
        contract_type=contract_type,
        base_asset=base_asset,
        settle_asset=settle_asset,
    )

    assert (match.product.product_id if match.product else None) == expected
    if expected is not None:
        assert match.multiplier == Decimal(multiplier)


@pytest.mark.parametrize(
    ("source", "reference", "multiplier", "agrees"),
    [
        ("46700", "59321.93", 1, True),
        ("1.2", "1234", 1, False),
        ("1234", "1.2", 1, False),
        # Edges of the band.
        ("300", "100", 1, True),
        ("301", "100", 1, False),
        ("34", "100", 1, True),
        ("33", "100", 1, False),
        ("0.0036", "3.6", 1000, True),
        ("0.0036", "3.6", 1, False),
        # Without both prices there is nothing to compare.
        (None, "100", 1, True),
        ("100", None, 1, True),
        ("0", "100", 1, True),
    ],
)
def test_price_agrees(
    source: str | None, reference: str | None, multiplier: int, agrees: bool
) -> None:
    result = price_agrees(
        Decimal(source) if source else None,
        Decimal(reference) if reference else None,
        Decimal(multiplier),
    )

    assert result is agrees


def test_cache_expires_and_evicts() -> None:
    now = [0.0]
    cache = TtlCache(max_entries=2, clock=lambda: now[0])
    loads: list[str] = []

    def load(value: str) -> str:
        loads.append(value)
        return value

    assert cache.get_or_load("a", 10, lambda: load("a1")) == "a1"
    assert cache.get_or_load("a", 10, lambda: load("a2")) == "a1"
    now[0] = 11
    assert cache.get_or_load("a", 10, lambda: load("a2")) == "a2"
    cache.get_or_load("b", 10, lambda: load("b"))
    cache.get_or_load("c", 10, lambda: load("c"))
    # "a" was the oldest, so it went when "c" arrived.
    assert cache.get_or_load("a", 10, lambda: load("a3")) == "a3"
    assert loads == ["a1", "a2", "b", "c", "a3"]
