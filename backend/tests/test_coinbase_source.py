"""The Coinbase client, against canned answers shaped like the real ones."""

import json
from datetime import UTC, datetime
from decimal import Decimal
from typing import Any

import httpx
import pytest

from app.marketdata.base import MarketDataError
from app.marketdata.coinbase import CoinbaseSource, parse_product

FUTURE_PERP = {
    "product_id": "BIP-20DEC30-CDE",
    "product_type": "FUTURE",
    "status": "",
    "price": "46710",
    "quote_increment": "0.01",
    "quote_currency_id": "USD",
    "base_currency_id": "",
    "trading_disabled": False,
    "is_disabled": False,
    "view_only": False,
    "future_product_details": {
        "contract_root_unit": "BTC",
        "contract_expiry": "2089-12-30T16:00:00Z",
        "funding_interval": "3600s",
        "non_crypto": False,
    },
}
SPOT = {
    "product_id": "BTC-USD",
    "product_type": "SPOT",
    "status": "online",
    "price": "46706.67",
    "quote_increment": "0.01",
    "quote_currency_id": "USD",
    "base_currency_id": "BTC",
    "trading_disabled": False,
    "is_disabled": False,
    "view_only": False,
    "future_product_details": None,
}


def changed(raw: dict[str, Any], **values: Any) -> dict[str, Any]:
    return {**raw, **values}


def in_details(raw: dict[str, Any], **values: Any) -> dict[str, Any]:
    return changed(raw, future_product_details={**raw["future_product_details"], **values})


@pytest.mark.parametrize(
    ("raw", "expected"),
    [
        (SPOT, ("BTC-USD", "spot", "BTC", True)),
        (FUTURE_PERP, ("BIP-20DEC30-CDE", "perp", "BTC", True)),
        (changed(SPOT, status="delisted"), ("BTC-USD", "spot", "BTC", False)),
        (changed(SPOT, trading_disabled=True), ("BTC-USD", "spot", "BTC", False)),
        (changed(SPOT, view_only=True), ("BTC-USD", "spot", "BTC", False)),
        (in_details(FUTURE_PERP, contract_expiry="2020-01-01T00:00:00Z"), None),
        # A dated future pays no funding, so it is not a perpetual.
        (in_details(FUTURE_PERP, funding_interval=None), None),
        # Indexes, metals and the like have no crypto price to compare with.
        (in_details(FUTURE_PERP, non_crypto=True), None),
        (changed(SPOT, product_type="UNKNOWN_PRODUCT_TYPE"), None),
    ],
)
def test_parse_product(raw: dict[str, Any], expected: tuple[str, str, str, bool] | None) -> None:
    result = parse_product(raw)

    if expected is None:
        # An expired perpetual is still listed, but never live.
        assert result is None or result.online is False
        return
    assert result is not None
    assert (result.product_id, result.market_type, result.base, result.online) == expected
    assert result.quote == "USD"


def source(handler: Any) -> tuple[CoinbaseSource, list[httpx.Request]]:
    seen: list[httpx.Request] = []

    def respond(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        response: httpx.Response = handler(request)
        return response

    client = httpx.Client(
        base_url="https://coinbase.example/market", transport=httpx.MockTransport(respond)
    )
    return CoinbaseSource(client, sleep=lambda seconds: None), seen


def candle(start: int, price: str = "100") -> dict[str, str]:
    return {
        "start": str(start),
        "low": price,
        "high": price,
        "open": price,
        "close": price,
        "volume": "1",
    }


def test_the_catalog_reads_every_page_of_both_kinds() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        params = request.url.params
        everything = {
            "SPOT": [SPOT, changed(SPOT, product_id="ETH-USD", base_currency_id="ETH")],
            "FUTURE": [FUTURE_PERP, in_details(FUTURE_PERP, funding_interval=None)],
        }
        rows = everything[params["product_type"]]
        offset = int(params["offset"])
        # One product a page, to make it page.
        return httpx.Response(
            200, json={"products": rows[offset : offset + 1], "num_products": len(rows)}
        )

    client, seen = source(handler)

    products = client.catalog()

    assert [p.product_id for p in products] == ["BTC-USD", "ETH-USD", "BIP-20DEC30-CDE"]
    assert len(seen) == 4


@pytest.mark.parametrize(
    ("interval", "granularity", "step"),
    [
        ("1m", "ONE_MINUTE", 60),
        ("5m", "FIVE_MINUTE", 300),
        ("15m", "FIFTEEN_MINUTE", 900),
        ("1h", "ONE_HOUR", 3600),
        ("4h", "FOUR_HOUR", 14400),
        ("1d", "ONE_DAY", 86400),
    ],
)
def test_candles_are_asked_for_in_windows_and_trimmed(
    interval: Any, granularity: str, step: int
) -> None:
    first = 1_797_000_000 // step * step
    # Starts partway into the first candle and runs 650 candles, which needs three requests.
    start = datetime.fromtimestamp(first + step // 2, UTC)
    end = datetime.fromtimestamp(first + 650 * step, UTC)

    def handler(request: httpx.Request) -> httpx.Response:
        params = request.url.params
        assert params["granularity"] == granularity
        low, high = int(params["start"]), int(params["end"])
        assert (high - low) // step <= 300
        # Newest first, as Coinbase sends them, with the candle before the window as well.
        rows = [candle(t) for t in range(high, low - 2 * step, -step)]
        return httpx.Response(200, json={"candles": rows})

    client, seen = source(handler)

    candles = client.candles("BTC-USD", interval, start, end)

    assert len(seen) == 3
    starts = [int(c.start.timestamp()) for c in candles]
    # The candle that was under way at `start` stays. `end` is not included.
    assert starts == list(range(first, first + 650 * step, step))


def test_a_quiet_period_has_no_candle() -> None:
    client, _ = source(lambda request: httpx.Response(200, json={"candles": []}))

    assert (
        client.candles(
            "BTC-USD", "1h", datetime(2026, 1, 1, tzinfo=UTC), datetime(2026, 1, 2, tzinfo=UTC)
        )
        == []
    )


def test_candle_values_are_exact_decimals() -> None:
    row = {**candle(1_797_000_000), "open": "46705.123456789012345678", "volume": "0.1"}
    client, _ = source(lambda request: httpx.Response(200, json={"candles": [row]}))

    (found,) = client.candles(
        "BTC-USD",
        "1h",
        datetime.fromtimestamp(1_797_000_000, UTC),
        datetime.fromtimestamp(1_797_003_600, UTC),
    )

    assert found.open == Decimal("46705.123456789012345678")
    assert found.volume == Decimal("0.1")


def test_ticker() -> None:
    body = {
        "trades": [{"price": "46706.67", "time": "2026-12-11T21:20:35.269167Z"}],
        "best_bid": "46706.66",
        "best_ask": "46706.68",
    }
    client, seen = source(lambda request: httpx.Response(200, json=body))

    ticker = client.ticker("BTC-USD")

    assert (ticker.price, ticker.bid, ticker.ask) == (
        Decimal("46706.67"),
        Decimal("46706.66"),
        Decimal("46706.68"),
    )
    assert ticker.time == datetime(2026, 12, 11, 21, 20, 35, 269167, tzinfo=UTC)
    assert seen[0].url.path == "/market/products/BTC-USD/ticker"


@pytest.mark.parametrize(
    "body",
    [{"trades": []}, {"nothing": 1}, {"trades": [{"price": "not a number"}]}, {"trades": [{}]}],
)
def test_a_ticker_without_a_usable_trade_is_an_error(body: dict[str, Any]) -> None:
    client, _ = source(lambda request: httpx.Response(200, json=body))

    with pytest.raises(MarketDataError):
        client.ticker("BTC-USD")


def test_a_busy_source_is_tried_once_more() -> None:
    answers = iter([httpx.Response(429), httpx.Response(200, json={"candles": []})])
    client, seen = source(lambda request: next(answers))

    client.candles(
        "BTC-USD", "1h", datetime(2026, 1, 1, tzinfo=UTC), datetime(2026, 1, 1, 1, tzinfo=UTC)
    )

    assert len(seen) == 2


@pytest.mark.parametrize(
    "handler",
    [
        lambda request: httpx.Response(503),
        lambda request: httpx.Response(400, json={"error": "INVALID_ARGUMENT"}),
        lambda request: httpx.Response(200, content=b"<html>"),
        lambda request: httpx.Response(200, json=[1, 2]),
        lambda request: (_ for _ in ()).throw(httpx.ConnectError("secret.example refused")),
    ],
)
def test_failures_become_one_error_that_names_no_address(handler: Any) -> None:
    client, _ = source(handler)

    with pytest.raises(MarketDataError) as error:
        client.ticker("BTC-USD")

    assert "example" not in str(error.value)


def test_a_malformed_catalog_is_an_error() -> None:
    client, _ = source(
        lambda request: httpx.Response(200, json={"products": [{"product_type": "SPOT"}]})
    )

    with pytest.raises(MarketDataError):
        client.catalog()


def test_the_requests_carry_no_credentials() -> None:
    client, seen = source(
        lambda request: httpx.Response(200, json={"products": [], "num_products": 0})
    )

    client.catalog()

    assert {"authorization", "cookie"}.isdisjoint(seen[0].headers)
    assert json.dumps(dict(seen[0].headers)).count("Bearer") == 0
