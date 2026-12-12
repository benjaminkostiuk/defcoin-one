"""Charts and prices for a trade's market. The price sources are faked."""

from datetime import UTC, datetime, timedelta
from decimal import Decimal
from typing import Any, cast
from uuid import UUID, uuid4

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.cli import main
from app.db.models import (
    Connection,
    Fill,
    Instrument,
    InstrumentMarketData,
    SyncRun,
    Trade,
    TradeFill,
)
from app.marketdata.service import MarketData
from tests.helpers import BEARER, client
from tests.market_helpers import BINANCE_CATALOG, NOW, FakeSource, product
from tests.test_imports import database
from tests.trade_helpers import START, add_trade


def market_data(
    coinbase: FakeSource, binance: FakeSource | None = None, now: datetime = NOW
) -> MarketData:
    """Binance lists nothing unless given, so Coinbase answers."""
    binance = binance or FakeSource([], name="Binance")
    return MarketData({"coinbase": coinbase, "binance": binance}, clock=lambda: now)


def ready(
    database_url: str, source: FakeSource | None = None, binance: FakeSource | None = None
) -> tuple[TestClient, FakeSource]:
    api = client(database_url)
    source = source or FakeSource()
    cast(FastAPI, api.app).state.market_data = market_data(source, binance)
    return api, source


def binance_source() -> FakeSource:
    return FakeSource(BINANCE_CATALOG, name="Binance")


def fake_command_line(
    monkeypatch: pytest.MonkeyPatch,
    database_url: str,
    coinbase: FakeSource | None = None,
    binance: FakeSource | None = None,
) -> None:
    sources = {
        "coinbase": coinbase or FakeSource(),
        "binance": binance or binance_source(),
    }
    monkeypatch.setenv("ENVIRONMENT", "development")
    monkeypatch.setenv("DATABASE_URL", database_url)
    monkeypatch.setattr("app.cli.default_sources", lambda: sources)


def candles(api: TestClient, trade_id: UUID, **params: Any) -> Any:
    return api.get(f"/api/v1/trades/{trade_id}/candles", params=params, headers=BEARER)


def instrument_id(database_url: str, asset: str, contract_type: str = "perpetual_future") -> UUID:
    with database(database_url) as db:
        found = db.scalars(
            select(Instrument).where(Instrument.native_key == f"{contract_type}:{asset}")
        ).one()
        return found.id


def add_fill(
    database_url: str, asset: str, price: str, contract_type: str = "perpetual_future"
) -> None:
    """A fill, which the price check compares the source's price with."""
    with database(database_url) as db, db.begin():
        instrument = db.scalars(
            select(Instrument).where(Instrument.native_key == f"{contract_type}:{asset}")
        ).one()
        run = SyncRun(connection_id=_connection(db), method="csv", status="succeeded")
        db.add(run)
        db.flush()
        db.add(
            Fill(
                connection_id=run.connection_id,
                instrument_id=instrument.id,
                external_id=str(uuid4()),
                side="buy",
                quantity=Decimal(1),
                price=Decimal(price),
                executed_at=START,
                source="csv",
                sync_run_id=run.id,
            )
        )


def _connection(db: Session) -> UUID:
    return db.scalars(select(Connection.id)).one()


def test_a_perpetual_trade_gets_the_perpetual_and_says_so(database_url: str) -> None:
    api, source = ready(database_url)
    trade_id = add_trade(database_url, asset="BTC")

    response = candles(api, trade_id, interval="5m")

    assert response.status_code == 200, response.text
    body = response.json()
    assert body["supported"] is True
    assert (body["source"], body["product_id"], body["market_type"], body["match_source"]) == (
        "Coinbase",
        "BIP-20DEC30-CDE",
        "perp",
        "auto",
    )
    assert body["interval"] == "5m"
    assert body["available_intervals"] == ["1m", "5m", "15m", "1h", "4h", "1d"]
    assert body["price_decimals"] == 0
    assert body["candles"][0]["close"] == "105"
    assert body["candles"][0]["time"].startswith("2026-01-05T11:30:00")
    # The trade ran 14:00 to 15:00, with 30 candles either side.
    (call,) = source.candle_calls
    assert call == (
        "BIP-20DEC30-CDE",
        "5m",
        START - timedelta(minutes=150),
        START + timedelta(hours=1, minutes=150),
    )


def test_the_match_is_stored_and_reused(database_url: str) -> None:
    api, source = ready(database_url)
    trade_id = add_trade(database_url, asset="BTC")
    candles(api, trade_id)
    with database(database_url) as db:
        (stored,) = db.scalars(select(InstrumentMarketData))
        assert (stored.provider, stored.product_id, stored.market_type, stored.match_source) == (
            "coinbase",
            "BIP-20DEC30-CDE",
            "perp",
            "auto",
        )
        verified_at = stored.verified_at

    # Another backend process, with nothing cached, uses the stored match.
    later = datetime(2026, 1, 6, tzinfo=UTC)
    api = client(database_url)
    cast(FastAPI, api.app).state.market_data = market_data(FakeSource(), now=later)
    body = candles(api, trade_id).json()

    assert body["product_id"] == "BIP-20DEC30-CDE"
    with database(database_url) as db:
        assert db.scalars(select(InstrumentMarketData.verified_at)).one() == verified_at


def test_a_perpetual_without_a_perpetual_falls_back_to_spot(database_url: str) -> None:
    api, _ = ready(database_url)
    trade_id = add_trade(database_url, asset="ETH")

    body = candles(api, trade_id).json()

    assert (body["product_id"], body["market_type"]) == ("ETH-USD", "spot")
    assert body["price_decimals"] == 2


@pytest.mark.parametrize(
    ("asset", "native_key_type", "reason"),
    [
        # The real-world asset sharing a ticker with a coin Coinbase lists.
        ("ANT", "perpetual_rwa_future", "No chart for contract type perpetual_rwa_future"),
        ("DOGE", "perpetual_future", "No live USD product for DOGE"),
        # Listed once, no longer trading.
        ("ANT", "perpetual_future", "No live USD product for ANT"),
    ],
)
def test_an_unsupported_market_is_a_normal_answer(
    asset: str, native_key_type: str, reason: str, database_url: str
) -> None:
    api, source = ready(database_url)
    trade_id = add_trade(database_url, asset=asset)
    with database(database_url) as db, db.begin():
        found = db.scalars(select(Instrument)).one()
        found.native_key = f"{native_key_type}:{asset}"
        found.contract_type = native_key_type

    response = candles(api, trade_id)

    assert response.status_code == 200
    body = response.json()
    assert body["supported"] is False
    assert body["reason"] == reason
    assert (body["source"], body["product_id"], body["market_type"]) == (None, None, None)
    assert (body["match_source"], body["candles"]) == ("none", [])
    assert source.candle_calls == []
    with database(database_url) as db:
        assert db.scalars(select(InstrumentMarketData.match_source)).all() == ["none"]


def test_a_product_at_a_very_different_price_is_refused(database_url: str) -> None:
    # Same ticker as a listed coin, but this market trades at $1,234.
    source = FakeSource([product("ANT-USD", "ANT", price="1.2")])
    api, source = ready(database_url, source)
    trade_id = add_trade(database_url, asset="ANT")
    add_fill(database_url, "ANT", "1234")

    body = candles(api, trade_id).json()

    assert body["supported"] is False
    assert "not the same asset" in body["reason"]
    assert source.candle_calls == []


def test_a_product_at_a_similar_price_is_accepted(database_url: str) -> None:
    api, _ = ready(database_url)
    trade_id = add_trade(database_url, asset="BTC")
    add_fill(database_url, "BTC", "59321.93")

    assert candles(api, trade_id).json()["supported"] is True


def test_a_market_with_no_match_is_looked_for_again_after_a_day(database_url: str) -> None:
    source = FakeSource([])
    api, source = ready(database_url, source)
    trade_id = add_trade(database_url, asset="BTC")
    assert candles(api, trade_id).json()["supported"] is False

    # Listed since.
    api, source = ready(database_url, FakeSource())
    assert candles(api, trade_id).json()["supported"] is False
    with database(database_url) as db, db.begin():
        db.scalars(select(InstrumentMarketData)).one().verified_at = NOW - timedelta(days=2)
    assert candles(api, trade_id).json()["product_id"] == "BIP-20DEC30-CDE"


def test_a_product_that_went_offline_is_replaced(database_url: str) -> None:
    api, _ = ready(database_url)
    trade_id = add_trade(database_url, asset="BTC")
    candles(api, trade_id)

    api, _ = ready(
        database_url,
        FakeSource(
            [product("BIP-20DEC30-CDE", "BTC", "perp", online=False), product("BTC-USD", "BTC")]
        ),
    )
    body = candles(api, trade_id).json()

    assert (body["product_id"], body["market_type"]) == ("BTC-USD", "spot")


def test_a_manual_match_is_never_replaced(database_url: str) -> None:
    api, _ = ready(database_url)
    trade_id = add_trade(database_url, asset="DOGE")
    other = instrument_id(database_url, "DOGE")
    with database(database_url) as db, db.begin():
        db.add(
            InstrumentMarketData(
                instrument_id=other,
                provider="coinbase",
                product_id="PEPE-USD",
                market_type="spot",
                price_multiplier=Decimal(1000),
                match_source="manual",
            )
        )
    # Even offline, and with a better match listed, it stays.
    api, source = ready(
        database_url,
        FakeSource([product("PEPE-USD", "PEPE", online=False), product("DOGE-USD", "DOGE")]),
    )

    body = candles(api, trade_id).json()

    assert (body["product_id"], body["match_source"]) == ("PEPE-USD", "manual")
    # The source's prices are multiplied to the market's.
    assert body["candles"][0]["close"] == "105000"
    assert body["candles"][0]["volume"] == "7"


def test_upstream_failure_is_a_clean_error(
    database_url: str, caplog: pytest.LogCaptureFixture
) -> None:
    api, source = ready(database_url)
    source.fails = True
    trade_id = add_trade(database_url, asset="BTC")

    response = candles(api, trade_id)

    assert response.status_code == 502
    assert response.json()["error"]["code"] == "market_data_unavailable"
    assert "503" not in response.text
    assert "Price source request failed" in caplog.text


def test_an_upstream_failure_after_the_match_is_known(database_url: str) -> None:
    api, source = ready(database_url)
    trade_id = add_trade(database_url, asset="BTC")
    candles(api, trade_id)
    # The catalog is cached, so only the candles fail.
    source.fails = True
    source.products = []

    response = candles(api, trade_id, interval="1h")

    assert response.status_code == 502
    assert response.json()["error"]["code"] == "market_data_unavailable"


@pytest.mark.parametrize(
    ("params", "start", "end"),
    [
        (
            {"from": "2026-01-05T10:00:00Z", "to": "2026-01-05T11:00:00-05:00"},
            datetime(2026, 1, 5, 10, tzinfo=UTC),
            datetime(2026, 1, 5, 16, tzinfo=UTC),
        ),
        # An open range stops at the candle under way.
        (
            {"from": "2026-01-05T10:00:00Z", "interval": "1h"},
            datetime(2026, 1, 5, 10, tzinfo=UTC),
            NOW + timedelta(hours=1),
        ),
    ],
)
def test_the_range_can_be_chosen(
    params: dict[str, str], start: datetime, end: datetime, database_url: str
) -> None:
    api, source = ready(database_url)
    trade_id = add_trade(database_url, asset="BTC")

    assert candles(api, trade_id, **params).status_code == 200

    assert source.candle_calls[0][2:] == (start, end)


@pytest.mark.parametrize(
    ("params", "code"),
    [
        ({"from": "2026-01-05T10:00:00Z", "to": "2026-01-05T09:00:00Z"}, "invalid_range"),
        ({"from": "2026-01-05T10:00:00Z", "to": "2026-01-05T10:00:00Z"}, "invalid_range"),
        (
            {"from": "2026-01-01T00:00:00Z", "to": "2026-01-05T00:00:00Z", "interval": "1m"},
            "range_too_large",
        ),
        ({"from": "2026-01-05T10:00:00"}, "invalid_request"),
        ({"interval": "6h"}, "invalid_request"),
    ],
)
def test_bad_ranges_are_refused_before_the_source_is_asked(
    params: dict[str, str], code: str, database_url: str
) -> None:
    api, source = ready(database_url)
    trade_id = add_trade(database_url, asset="BTC")

    response = candles(api, trade_id, **params)

    assert response.status_code == 422
    assert response.json()["error"]["code"] == code
    assert source.candle_calls == []


def test_an_open_trade_runs_up_to_now(database_url: str) -> None:
    api, source = ready(database_url)
    trade_id = add_trade(database_url, asset="BTC", status="open")

    candles(api, trade_id, interval="1h")

    start, end = source.candle_calls[0][2:]
    assert start == START - timedelta(hours=30)
    # Now, plus the candle under way, rather than 30 candles into the future.
    assert end == NOW + timedelta(hours=1)


def test_an_unknown_trade_is_not_found(database_url: str) -> None:
    api, _ = ready(database_url)

    response = candles(api, uuid4())

    assert response.status_code == 404
    assert response.json()["error"]["code"] == "trade_not_found"


def test_the_price(database_url: str) -> None:
    api, source = ready(database_url)
    add_trade(database_url, asset="BTC")

    response = api.get(
        f"/api/v1/instruments/{instrument_id(database_url, 'BTC')}/price", headers=BEARER
    )

    assert response.status_code == 200, response.text
    assert response.json() == {
        "supported": True,
        "reason": None,
        "source": "Coinbase",
        "product_id": "BIP-20DEC30-CDE",
        "market_type": "perp",
        "match_source": "auto",
        "price": "46705.5",
        "bid": "46705",
        "ask": "46706",
        "time": "2026-01-05T18:00:00Z",
    }
    assert source.ticker_calls == ["BIP-20DEC30-CDE"]


def test_the_price_of_an_unsupported_market_is_blank(database_url: str) -> None:
    api, source = ready(database_url)
    add_trade(database_url, asset="DOGE")

    body = api.get(
        f"/api/v1/instruments/{instrument_id(database_url, 'DOGE')}/price", headers=BEARER
    ).json()

    assert body["supported"] is False
    assert (body["price"], body["bid"], body["ask"], body["time"]) == (None, None, None, None)
    assert source.ticker_calls == []


@pytest.mark.parametrize("path", ["instruments/{}/price", "trades/{}/candles"])
def test_unknown_ids_and_no_login(path: str, database_url: str) -> None:
    api, _ = ready(database_url)
    url = f"/api/v1/{path.format(uuid4())}"

    assert api.get(url, headers=BEARER).status_code == 404
    assert api.get(url).status_code == 401


def test_map_by_hand_from_the_command_line(
    database_url: str, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    add_trade(database_url, asset="DOGE")
    target = instrument_id(database_url, "DOGE")
    fake_command_line(monkeypatch, database_url)

    main(["map-instrument", str(target), "PEPE-USD", "--multiplier", "1000"])

    assert "now uses Coinbase PEPE-USD (spot)" in capsys.readouterr().out
    with database(database_url) as db:
        row = db.scalars(select(InstrumentMarketData)).one()
        assert (row.product_id, row.match_source, row.price_multiplier) == (
            "PEPE-USD",
            "manual",
            Decimal(1000),
        )


@pytest.mark.parametrize(
    ("arguments", "message"),
    [
        (["BTC-EUR"], "not a spot or perpetual product listed"),
        (["ANT-USD"], "not open for trading"),
        (["SOL-EUR"], "is priced in EUR"),
        (["BTC-USD", "--multiplier", "0"], "multiplier must be above zero"),
    ],
)
def test_map_by_hand_refuses_what_cannot_be_used(
    arguments: list[str],
    message: str,
    database_url: str,
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    add_trade(database_url, asset="DOGE")
    target = instrument_id(database_url, "DOGE")
    fake_command_line(monkeypatch, database_url)

    with pytest.raises(SystemExit, match=message):
        main(["map-instrument", str(target), *arguments])

    with database(database_url) as db:
        assert db.scalars(select(InstrumentMarketData)).all() == []


def test_force_skips_the_liveness_check(database_url: str, monkeypatch: pytest.MonkeyPatch) -> None:
    add_trade(database_url, asset="DOGE")
    target = instrument_id(database_url, "DOGE")
    fake_command_line(monkeypatch, database_url)

    main(["map-instrument", str(target), "ANT-USD", "--force"])

    with database(database_url) as db:
        assert db.scalars(select(InstrumentMarketData.product_id)).all() == ["ANT-USD"]


def add_parts(database_url: str, trade_id: UUID, parts: list[tuple[str, str]]) -> None:
    """The fills of a trade, as (role, quantity), which say how much is still open."""
    with database(database_url) as db, db.begin():
        trade = db.get_one(Trade, trade_id)
        run = SyncRun(connection_id=trade.connection_id, method="csv", status="succeeded")
        db.add(run)
        db.flush()
        for role, quantity in parts:
            fill = Fill(
                connection_id=trade.connection_id,
                instrument_id=trade.instrument_id,
                external_id=str(uuid4()),
                side="buy" if (role == "open") == (trade.direction == "long") else "sell",
                quantity=Decimal(quantity),
                price=trade.open_price,
                executed_at=START,
                source="csv",
                sync_run_id=run.id,
            )
            db.add(fill)
            db.flush()
            db.add(
                TradeFill(trade_id=trade_id, fill_id=fill.id, role=role, quantity=Decimal(quantity))
            )


def unrealized(api: TestClient) -> Any:
    response = api.get("/api/v1/trades/unrealized", headers=BEARER)
    assert response.status_code == 200, response.text
    return response.json()["items"]


def open_trade(database_url: str, asset: str = "BTC", direction: str = "long") -> UUID:
    return add_trade(
        database_url, asset=asset, status="open", direction=direction, open_price="46000"
    )


# The fake source's last trade is at 46705.5, which is 705.5 above the entry.
@pytest.mark.parametrize(
    ("direction", "parts", "quantity", "pnl"),
    [
        ("long", [("open", "2")], "2", "1411"),
        ("short", [("open", "2")], "2", "-1411"),
        ("long", [("open", "2"), ("close", "1.5")], "0.5", "352.75"),
        ("short", [("open", "0.1"), ("open", "0.2"), ("close", "0.1")], "0.2", "-141.1"),
    ],
)
def test_an_open_trade_is_priced_on_what_is_still_open(
    database_url: str, direction: str, parts: list[tuple[str, str]], quantity: str, pnl: str
) -> None:
    api, _ = ready(database_url)
    trade_id = open_trade(database_url, direction=direction)
    add_parts(database_url, trade_id, parts)

    [item] = unrealized(api)

    assert item["trade_id"] == str(trade_id)
    assert (item["quantity"], item["price"], item["unrealized_pnl"]) == (quantity, "46705.5", pnl)
    assert item["price_time"] == "2026-01-05T18:00:00Z"
    assert (item["source"], item["market_type"], item["reason"]) == ("Coinbase", "perp", None)


def test_only_open_trades_are_priced(database_url: str) -> None:
    api, source = ready(database_url)
    add_trade(database_url, asset="BTC")

    assert unrealized(api) == []
    assert source.ticker_calls == []


@pytest.mark.parametrize(
    ("asset", "fails", "supported", "reason"),
    [
        ("ZZZ", False, False, "No live USD product for ZZZ"),
        ("BTC", True, False, "The price source is unavailable"),
    ],
)
def test_a_trade_that_cannot_be_priced_says_why(
    database_url: str, asset: str, fails: bool, supported: bool, reason: str
) -> None:
    api, source = ready(database_url)
    source.fails = fails
    add_parts(database_url, open_trade(database_url, asset), [("open", "2")])

    [item] = unrealized(api)

    assert (item["supported"], item["price"], item["unrealized_pnl"]) == (supported, None, None)
    assert item["reason"] == reason


def test_one_trade_without_a_price_does_not_stop_the_others(database_url: str) -> None:
    api, _ = ready(database_url)
    for asset in ("ZZZ", "BTC"):
        add_parts(database_url, open_trade(database_url, asset), [("open", "2")])

    assert sorted(item["unrealized_pnl"] or "" for item in unrealized(api)) == ["", "1411"]


def test_unrealized_pnl_needs_a_login(database_url: str) -> None:
    api, _ = ready(database_url)

    assert api.get("/api/v1/trades/unrealized").status_code == 401


def stored_match(database_url: str) -> tuple[str, str | None, str]:
    with database(database_url) as db:
        row = db.scalars(select(InstrumentMarketData)).one()
        return row.provider, row.product_id, row.match_source


def test_a_perpetual_gets_binance_first(database_url: str) -> None:
    binance = binance_source()
    api, coinbase = ready(database_url, binance=binance)
    trade_id = add_trade(database_url, asset="BTC")

    body = candles(api, trade_id).json()

    assert (body["source"], body["product_id"], body["market_type"]) == (
        "Binance",
        "BTCUSDT",
        "perp",
    )
    assert body["price_decimals"] == 1
    assert [call[0] for call in binance.candle_calls] == ["BTCUSDT"]
    assert (coinbase.catalog_calls, coinbase.candle_calls) == (0, [])
    assert stored_match(database_url) == ("binance", "BTCUSDT", "auto")


def test_a_spot_market_never_asks_binance(database_url: str) -> None:
    binance = binance_source()
    api, _ = ready(database_url, binance=binance)
    trade_id = add_trade(database_url, asset="BTC")
    with database(database_url) as db, db.begin():
        found = db.scalars(select(Instrument)).one()
        found.native_key = "spot:BTC"
        found.contract_type = "spot"

    body = candles(api, trade_id).json()

    assert (body["source"], body["product_id"]) == ("Coinbase", "BTC-USD")
    assert binance.catalog_calls == 0


def test_a_binance_price_that_disagrees_leaves_it_to_coinbase(database_url: str) -> None:
    binance = FakeSource(
        [product("ANTUSDT", "ANT", "perp", price="121", quote="USDT")], name="Binance"
    )
    api, _ = ready(database_url, FakeSource([product("ANT-USD", "ANT", price="1.2")]), binance)
    trade_id = add_trade(database_url, asset="ANT")
    add_fill(database_url, "ANT", "1.3")

    assert candles(api, trade_id).json()["product_id"] == "ANT-USD"


def test_an_unreachable_binance_is_not_replaced_by_coinbase(database_url: str) -> None:
    binance = binance_source()
    binance.fails = True
    api, coinbase = ready(database_url, binance=binance)
    trade_id = add_trade(database_url, asset="BTC")

    response = candles(api, trade_id)

    assert response.status_code == 502
    assert response.json()["error"]["code"] == "market_data_unavailable"
    assert coinbase.catalog_calls == 0
    with database(database_url) as db:
        assert db.scalars(select(InstrumentMarketData)).all() == []


def test_an_earlier_coinbase_match_stays_until_rematched(
    database_url: str, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    api, _ = ready(database_url)
    trade_id = add_trade(database_url, asset="BTC")
    candles(api, trade_id)
    api, _ = ready(database_url, binance=binance_source())
    assert candles(api, trade_id).json()["source"] == "Coinbase"

    fake_command_line(monkeypatch, database_url)
    main(["rematch-instruments", "--asset", "BTC"])

    assert "perpetual_future:BTC now uses Binance BTCUSDT (perp)" in capsys.readouterr().out
    assert stored_match(database_url) == ("binance", "BTCUSDT", "auto")
    assert candles(api, trade_id).json()["source"] == "Binance"


def test_a_rematch_that_cannot_reach_binance_changes_nothing(
    database_url: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    api, _ = ready(database_url)
    candles(api, add_trade(database_url, asset="BTC"))
    binance = binance_source()
    binance.fails = True
    fake_command_line(monkeypatch, database_url, binance=binance)

    with pytest.raises(SystemExit, match="perpetual_future:BTC, which is unchanged"):
        main(["rematch-instruments"])

    assert stored_match(database_url) == ("coinbase", "BIP-20DEC30-CDE", "auto")


def test_a_rematch_leaves_a_manual_match_and_needs_no_source_for_it(
    database_url: str, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    add_trade(database_url, asset="BTC")
    target = instrument_id(database_url, "BTC")
    binance = binance_source()
    binance.fails = True
    fake_command_line(monkeypatch, database_url, binance=binance)
    main(["map-instrument", str(target), "BTC-USD"])

    main(["rematch-instruments"])

    assert "is mapped by hand to BTC-USD" in capsys.readouterr().out
    assert stored_match(database_url) == ("coinbase", "BTC-USD", "manual")


def test_map_by_hand_to_binance(
    database_url: str, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    add_trade(database_url, asset="DOGE")
    target = instrument_id(database_url, "DOGE")
    fake_command_line(monkeypatch, database_url)

    main(
        ["map-instrument", str(target), "1000PEPEUSDT", "--provider", "binance"]
        + ["--multiplier", "0.001"]
    )

    assert "now uses Binance 1000PEPEUSDT (perp)" in capsys.readouterr().out
    assert stored_match(database_url) == ("binance", "1000PEPEUSDT", "manual")


def test_rematch_an_asset_with_no_instrument(
    database_url: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    add_trade(database_url, asset="BTC")
    fake_command_line(monkeypatch, database_url)

    with pytest.raises(SystemExit, match="no such instrument"):
        main(["rematch-instruments", "--asset", "ZZZ"])
