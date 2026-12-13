"""The Binance client, against canned answers shaped like the real ones."""

from collections.abc import Callable
from datetime import UTC, datetime
from decimal import Decimal
from typing import Any

import httpx
import pytest

from app.marketdata.base import MarketDataError
from app.marketdata.binance import BinanceSource, parse_product

BTC = {
    "symbol": "BTCUSDT",
    "contractType": "PERPETUAL",
    "status": "TRADING",
    "baseAsset": "BTC",
    "quoteAsset": "USDT",
    "underlyingType": "COIN",
    "filters": [{"filterType": "PRICE_FILTER", "tickSize": "0.10"}],
}


def changed(**values: Any) -> dict[str, Any]:
    return {**BTC, **values}


@pytest.mark.parametrize(
    ("raw", "online"),
    [
        (BTC, True),
        (changed(status="SETTLING"), False),
        (changed(contractType="CURRENT_QUARTER"), None),
        # Stocks and commodities, which can share a ticker with a coin.
        (changed(contractType="TRADIFI_PERPETUAL", underlyingType="EQUITY"), None),
        (changed(underlyingType="INDEX"), None),
    ],
)
def test_parse_product(raw: dict[str, Any], online: bool | None) -> None:
    result = parse_product(raw, Decimal("47341.2"))

    if online is None:
        assert result is None
        return
    assert result is not None
    assert (result.product_id, result.market_type, result.base, result.quote) == (
        "BTCUSDT",
        "perp",
        "BTC",
        "USDT",
    )
    assert result.online is online
    assert (result.price, result.price_increment) == (Decimal("47341.2"), Decimal("0.10"))


def source(handler: Callable[[httpx.Request], httpx.Response]) -> tuple[BinanceSource, list[Any]]:
    seen: list[httpx.Request] = []

    def respond(request: httpx.Request) -> httpx.Response:
        seen.append(request)
        return handler(request)

    client = httpx.Client(
        base_url="https://binance.example", transport=httpx.MockTransport(respond)
    )
    return BinanceSource(client, sleep=lambda seconds: None), seen


def test_the_catalog_takes_prices_from_the_ticker() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/fapi/v1/exchangeInfo":
            eth = changed(symbol="ETHUSDT", baseAsset="ETH")
            return httpx.Response(200, json={"symbols": [BTC, eth]})
        return httpx.Response(200, json=[{"symbol": "BTCUSDT", "price": "47341.20"}])

    client, seen = source(handler)

    assert [(p.product_id, p.price) for p in client.catalog()] == [
        ("BTCUSDT", Decimal("47341.20")),
        ("ETHUSDT", None),
    ]
    assert [request.url.path for request in seen] == [
        "/fapi/v1/exchangeInfo",
        "/fapi/v2/ticker/price",
    ]


def kline(start: int, price: str = "100") -> list[Any]:
    return [start * 1000, price, price, price, price, "1", start * 1000 + 1, "1", 1, "1", "1", "0"]


def klines(first: int, step: int) -> Callable[[httpx.Request], httpx.Response]:
    """Every candle from `first` on, chosen as Binance chooses them."""

    def handler(request: httpx.Request) -> httpx.Response:
        params = request.url.params
        low, high = int(params["startTime"]) // 1000, int(params["endTime"]) // 1000
        starts = [t for t in range(first, high + 1, step) if t >= low]
        return httpx.Response(200, json=[kline(t) for t in starts[: int(params["limit"])]])

    return handler


@pytest.mark.parametrize(
    ("interval", "step"),
    [("1m", 60), ("5m", 300), ("15m", 900), ("1h", 3600), ("4h", 14400), ("1d", 86400)],
)
def test_candles_are_paged_and_trimmed(interval: Any, step: int) -> None:
    first = 1_797_000_000 // step * step
    # Starts partway into the first candle and runs 2,000 candles, which needs two requests.
    start = datetime.fromtimestamp(first + step // 2, UTC)
    end = datetime.fromtimestamp(first + 2000 * step, UTC)
    client, seen = source(klines(first - 5 * step, step))

    candles = client.candles("BTCUSDT", interval, start, end)

    assert [request.url.params["limit"] for request in seen] == ["1500", "500"]
    assert {request.url.params["interval"] for request in seen} == {interval}
    starts = [int(c.start.timestamp()) for c in candles]
    # The candle that was under way at `start` stays. `end` is not included.
    assert starts == list(range(first, first + 2000 * step, step))


def test_a_short_answer_ends_the_paging() -> None:
    client, seen = source(lambda request: httpx.Response(200, json=[]))

    assert (
        client.candles(
            "BTCUSDT", "1m", datetime(2026, 1, 1, tzinfo=UTC), datetime(2026, 1, 3, tzinfo=UTC)
        )
        == []
    )
    assert len(seen) == 1


def test_candle_values_are_exact_decimals() -> None:
    row = kline(1_797_000_000, "46705.123456789012345678")
    client, _ = source(lambda request: httpx.Response(200, json=[row]))

    (found,) = client.candles(
        "BTCUSDT",
        "1h",
        datetime.fromtimestamp(1_797_000_000, UTC),
        datetime.fromtimestamp(1_797_003_600, UTC),
    )

    assert found.open == Decimal("46705.123456789012345678")


def test_ticker() -> None:
    def handler(request: httpx.Request) -> httpx.Response:
        assert request.url.params["symbol"] == "BTCUSDT"
        if request.url.path == "/fapi/v2/ticker/price":
            return httpx.Response(200, json={"price": "47341.20", "time": 1797043222650})
        return httpx.Response(200, json={"bidPrice": "47341.20", "askPrice": "47341.30"})

    client, _ = source(handler)

    ticker = client.ticker("BTCUSDT")

    assert (ticker.price, ticker.bid, ticker.ask) == (
        Decimal("47341.20"),
        Decimal("47341.20"),
        Decimal("47341.30"),
    )
    assert ticker.time == datetime(2026, 12, 12, 2, 40, 22, 650000, tzinfo=UTC)


@pytest.mark.parametrize(
    ("status", "attempts"),
    # Asking again after "too many requests" risks a ban, and a refused region stays refused.
    [(429, 1), (418, 1), (451, 1), (503, 2)],
)
def test_what_is_tried_again(status: int, attempts: int) -> None:
    client, seen = source(lambda request: httpx.Response(status))

    with pytest.raises(MarketDataError, match=str(status)):
        client.ticker("BTCUSDT")

    assert len(seen) == attempts


@pytest.mark.parametrize(
    "body",
    [{"code": -1121, "msg": "Invalid symbol."}, [1, 2], "text", [["not a time"]]],
)
def test_an_unexpected_answer_is_an_error(body: Any) -> None:
    client, _ = source(lambda request: httpx.Response(200, json=body))
    day = datetime(2026, 1, 1, tzinfo=UTC), datetime(2026, 1, 2, tzinfo=UTC)

    with pytest.raises(MarketDataError):
        client.ticker("BTCUSDT")
    with pytest.raises(MarketDataError):
        client.candles("BTCUSDT", "1h", *day)
    with pytest.raises(MarketDataError):
        client.catalog()


def test_the_requests_carry_no_credentials() -> None:
    client, seen = source(lambda request: httpx.Response(200, json=[]))

    client.candles(
        "BTCUSDT", "1h", datetime(2026, 1, 1, tzinfo=UTC), datetime(2026, 1, 2, tzinfo=UTC)
    )

    assert {"authorization", "cookie", "x-mbx-apikey"}.isdisjoint(seen[0].headers)
