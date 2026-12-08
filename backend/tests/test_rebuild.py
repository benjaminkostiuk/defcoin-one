from datetime import UTC, datetime, timedelta
from decimal import Decimal
from typing import Any
from uuid import UUID

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, delete, func, select

from app.cli import main
from app.db.models import CashEvent, Connection, Fill, Instrument, SyncRun, Trade, TradeFill
from app.db.session import create_session_factory, parse_database_url
from app.trades import rebuild
from app.trades.rebuild import Rebuilt, rebuild_all
from tests.helpers import BEARER, client
from tests.test_imports import connect, counts, database, fills_in, row_counts, send

START = datetime(2026, 1, 5, 14, 0, tzinfo=UTC)


def at(minute: float) -> datetime:
    return START + timedelta(minutes=minute)


def wire(
    minute: int,
    side: str,
    quantity: str = "1",
    price: str = "100",
    *,
    fee: str | None = None,
    asset: str = "BTC",
) -> dict[str, Any]:
    """A fill as the import takes it. The minute and asset make its ID."""
    return {
        "external_id": f"{asset}-{minute}",
        "instrument": {
            "native_key": f"perpetual_future:{asset}",
            "contract_type": "perpetual_future",
            "base_asset": asset,
            "settle_asset": "USD",
        },
        "side": side,
        "kind": "trade",
        "quantity": quantity,
        "price": price,
        "fee": fee,
        "liquidation_trigger_price": None,
        "executed_at": at(minute).isoformat(),
    }


def trades(database_url: str) -> list[Trade]:
    with database(database_url) as db:
        return list(db.scalars(select(Trade).order_by(Trade.opened_at, Trade.id)))


def parts(database_url: str, trade_id: UUID) -> list[tuple[str, str, Decimal]]:
    """(fill external ID, role, quantity) in time order."""
    with database(database_url) as db:
        rows = db.execute(
            select(Fill.external_id, TradeFill.role, TradeFill.quantity)
            .join(Fill, Fill.id == TradeFill.fill_id)
            .where(TradeFill.trade_id == trade_id)
            .order_by(Fill.executed_at)
        )
        return [(external_id, role, quantity) for external_id, role, quantity in rows]


def snapshot(database_url: str, *, timestamps: bool = True) -> list[dict[str, Any]]:
    """Every trade row, optionally without the time it was last worked out."""
    left_out = set() if timestamps else {"recalculated_at"}
    return [
        {
            column.key: getattr(trade, column.key)
            for column in Trade.__table__.columns
            if column.key not in left_out
        }
        for trade in trades(database_url)
    ]


def run_rebuild(database_url: str) -> list[Rebuilt]:
    engine = create_engine(parse_database_url(database_url))
    return list(rebuild_all(create_session_factory(engine)))


def add_events(database_url: str, *events: tuple[str, str, float | None]) -> None:
    """Insert (kind, amount, minute) rows on BTC for the only connection with a run.

    Nothing imports cash events yet. A minute of None means the event names no market.
    """
    with database(database_url) as db, db.begin():
        run = db.scalars(select(SyncRun).order_by(SyncRun.started_at).limit(1)).one()
        instrument = db.scalars(
            select(Instrument.id).where(Instrument.native_key == "perpetual_future:BTC")
        ).one()
        for number, (kind, amount, minute) in enumerate(events):
            db.add(
                CashEvent(
                    connection_id=run.connection_id,
                    instrument_id=None if minute is None else instrument,
                    external_id=f"event-{number}",
                    kind=kind,
                    amount=Decimal(amount),
                    asset="USD",
                    occurred_at=at(minute or 0),
                    source="manual",
                    sync_run_id=run.id,
                )
            )


def assignments(database_url: str) -> dict[str, UUID | None]:
    with database(database_url) as db:
        return {event.external_id: event.trade_id for event in db.scalars(select(CashEvent))}


def imported(database_url: str, *fills: dict[str, Any]) -> tuple[TestClient, str]:
    api = client(database_url)
    path = connect(api)
    counts(send(api, path, list(fills)))
    return api, path


def test_the_fixture_makes_three_closed_trades(database_url: str) -> None:
    api = client(database_url)
    path = connect(api)

    send(api, path, fills_in(api, path))

    built = trades(database_url)
    assert [
        (trade.direction, trade.status, trade.close_reason, trade.net_pnl) for trade in built
    ] == [
        ("long", "closed", "trade", Decimal("5.005")),
        ("long", "closed", "liquidation", Decimal("-1.9975")),
        ("short", "closed", "trade", Decimal("2.2839")),
    ]
    assert sum(trade.net_pnl or Decimal(0) for trade in built) == Decimal("5.2914")
    first = built[0]
    assert (first.gross_pnl, first.fees, first.funding) == (first.net_pnl, Decimal(0), Decimal(0))
    assert (first.max_size, first.open_price, first.close_price, first.open_value) == (
        Decimal("0.02"),
        Decimal("50000"),
        Decimal("50250.25"),
        Decimal("1000"),
    )
    assert first.estimated_take_profit == Decimal("50250.25")
    assert first.estimated_stop_loss is None
    assert first.review_flags == []
    with database(database_url) as db:
        assert db.scalar(select(func.count()).select_from(TradeFill)) == 6


def test_a_second_import_leaves_the_trades_alone(
    database_url: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    api = client(database_url)
    path = connect(api)
    fills = fills_in(api, path)
    send(api, path, fills)
    before = snapshot(database_url)

    def fail(*_: object) -> None:
        raise AssertionError("nothing changed, so nothing should be rebuilt")

    monkeypatch.setattr(rebuild, "build_trades", fail)

    assert counts(send(api, path, fills)) == (0, 0, 6)
    assert api.patch(path, json={"nickname": "Renamed"}, headers=BEARER).status_code == 200
    assert snapshot(database_url) == before


# Fills as (minute, side). `ids` gives, for each trade afterwards, which earlier trade's ID it
# has (by position), or None for a new one.
@pytest.mark.parametrize(
    ("first", "late", "statuses", "ids"),
    [
        pytest.param([(0, "buy")], [(10, "sell")], ["closed"], [0], id="an open trade closes"),
        pytest.param(
            [(0, "buy"), (30, "sell")],
            [(10, "sell"), (20, "buy")],
            ["closed", "closed"],
            [0, None],
            id="one trade splits",
        ),
        pytest.param(
            [(0, "buy"), (10, "sell"), (20, "buy"), (30, "sell")],
            [(5, "buy")],
            ["open"],
            [0],
            id="two closed trades merge into an open one",
        ),
        pytest.param(
            [(0, "buy"), (10, "sell"), (20, "buy")],
            [(5, "buy")],
            ["open"],
            [0],
            id="a closed trade becomes the open one",
        ),
        pytest.param(
            [(10, "sell"), (20, "buy"), (30, "sell")],
            [(0, "buy")],
            ["closed", "closed"],
            [0, 1],
            id="history started mid-position",
        ),
        pytest.param(
            [(10, "buy")],
            [(0, "buy"), (5, "sell"), (20, "sell")],
            ["closed", "closed"],
            [None, 0],
            id="the open trade closes after an earlier one appears",
        ),
        pytest.param(
            [(0, "buy"), (10, "sell"), (20, "buy")],
            [(30, "sell"), (40, "sell")],
            ["closed", "closed", "open"],
            [0, 1, None],
            id="the open position moves to a new trade",
        ),
    ],
)
def test_late_fills(
    first: list[tuple[int, str]],
    late: list[tuple[int, str]],
    statuses: list[str],
    ids: list[int | None],
    database_url: str,
) -> None:
    api, path = imported(database_url, *(wire(minute, side) for minute, side in first))
    before = [trade.id for trade in trades(database_url)]

    counts(send(api, path, [wire(minute, side) for minute, side in late]))

    after = trades(database_url)
    assert [trade.status for trade in after] == statuses
    # A trade that reopens must lose what only a closed one has.
    for trade in after:
        closing = [trade.closed_at, trade.close_reason, trade.gross_pnl, trade.net_pnl]
        assert [value is None for value in closing] == [trade.status == "open"] * 4
    assert [before.index(t.id) if t.id in before else None for t in after] == ids
    used = [part for trade in after for part in parts(database_url, trade.id)]
    assert len(used) == len(first) + len(late)


def test_a_changed_fill_recalculates_its_trade(database_url: str) -> None:
    api, path = imported(database_url, wire(0, "buy"), wire(10, "sell", price="110"))
    [before] = trades(database_url)

    counts(send(api, path, [wire(10, "sell", price="95")]))

    [after] = trades(database_url)
    assert after.id == before.id
    assert (before.net_pnl, after.net_pnl) == (Decimal(10), Decimal(-5))
    assert (after.estimated_stop_loss, after.estimated_take_profit) == (Decimal(95), None)
    assert after.recalculated_at > before.recalculated_at


def test_a_flip_fill_belongs_to_two_trades(database_url: str) -> None:
    imported(
        database_url,
        wire(0, "buy"),
        wire(10, "sell", "3", fee="0.9"),
        wire(20, "buy", "2"),
    )

    closed, flipped = trades(database_url)

    assert parts(database_url, closed.id) == [
        ("BTC-0", "open", Decimal(1)),
        ("BTC-10", "close", Decimal(1)),
    ]
    assert parts(database_url, flipped.id) == [
        ("BTC-10", "open", Decimal(2)),
        ("BTC-20", "close", Decimal(2)),
    ]
    assert (closed.fees, flipped.fees) == (Decimal("0.3"), Decimal("0.6"))


@pytest.mark.parametrize(
    ("moved", "expected"),
    [
        pytest.param(
            [wire(10, "sell")],
            [("BTC", "open", True), ("ETH", "open", False)],
            id="one fill moves",
        ),
        pytest.param(
            [wire(0, "buy"), wire(10, "sell")],
            [("ETH", "closed", True)],
            id="the whole trade moves",
        ),
    ],
)
def test_a_fill_corrected_to_another_instrument(
    moved: list[dict[str, Any]], expected: list[tuple[str, str, bool]], database_url: str
) -> None:
    api, path = imported(database_url, wire(0, "buy"), wire(10, "sell"))
    [before] = trades(database_url)
    eth = wire(0, "buy", asset="ETH")["instrument"]

    counts(send(api, path, [{**fill, "instrument": eth} for fill in moved]))

    with database(database_url) as db:
        assets = {row.id: row.base_asset for row in db.scalars(select(Instrument))}
    assert [
        (assets[trade.instrument_id], trade.status, trade.id == before.id)
        for trade in trades(database_url)
    ] == expected


def test_each_instrument_and_connection_is_separate(database_url: str) -> None:
    api, first = imported(database_url, wire(0, "buy"), wire(1, "sell", asset="ETH"))
    second = connect(api, "Second")

    counts(send(api, second, [wire(2, "sell")]))

    # Had they shared a position, these would have closed each other.
    assert [(trade.direction, trade.status) for trade in trades(database_url)] == [
        ("long", "open"),
        ("short", "open"),
        ("short", "open"),
    ]


def test_cash_events_are_assigned_and_counted(database_url: str) -> None:
    api, path = imported(
        database_url,
        wire(0, "buy"),
        wire(10, "sell", price="110"),
        wire(20, "buy"),
    )
    add_events(
        database_url,
        ("fee", "-0.5", 0),
        ("funding", "-2", 5),
        ("funding", "-1", 15),
        ("fee", "-0.25", 20),
        ("fee", "-9", None),
    )

    run_rebuild(database_url)

    closed, still_open = trades(database_url)
    assert (closed.fees, closed.funding, closed.net_pnl) == (
        Decimal("0.5"),
        Decimal(-2),
        Decimal("7.5"),
    )
    assert (still_open.fees, still_open.funding, still_open.net_pnl) == (
        Decimal("0.25"),
        Decimal(0),
        None,
    )
    assert assignments(database_url) == {
        "event-0": closed.id,
        "event-1": closed.id,
        "event-2": None,
        "event-3": still_open.id,
        "event-4": None,
    }

    # A late fill removes the gap between the trades, and the events follow.
    counts(send(api, path, [wire(12, "buy"), wire(16, "sell")]))

    first, middle, last = trades(database_url)
    assert (first.id, last.id) == (closed.id, still_open.id)
    assert assignments(database_url)["event-2"] == middle.id
    assert (middle.funding, middle.net_pnl) == (Decimal(-1), Decimal(-1))


def test_rebuilding_again_changes_nothing(database_url: str) -> None:
    api = client(database_url)
    path = connect(api)
    send(api, path, fills_in(api, path))
    add_events(database_url, ("funding", "-1", 0))
    run_rebuild(database_url)
    before = snapshot(database_url, timestamps=False)
    with database(database_url) as db:
        events = [(event.trade_id, event.updated_at) for event in db.scalars(select(CashEvent))]

    first = run_rebuild(database_url)
    second = run_rebuild(database_url)

    assert first == second
    assert snapshot(database_url, timestamps=False) == before
    with database(database_url) as db:
        assert events == [
            (event.trade_id, event.updated_at) for event in db.scalars(select(CashEvent))
        ]


def test_rebuild_covers_fills_without_trades_and_deleted_connections(database_url: str) -> None:
    # As if the fills had been imported before trades existed.
    api, path = imported(database_url, wire(0, "buy"), wire(10, "sell", price="110"))
    second = connect(api, "Second")
    counts(send(api, second, [wire(0, "sell")]))
    connect(api, "Empty")
    api.delete(path, headers=BEARER)
    with database(database_url) as db, db.begin():
        db.execute(delete(Trade))

    summaries = run_rebuild(database_url)

    assert summaries == [
        Rebuilt("Main", deleted=True, closed=1, open=0, net_pnl=Decimal(10)),
        Rebuilt("Second", deleted=False, closed=0, open=1, net_pnl=Decimal(0)),
        Rebuilt("Empty", deleted=False, closed=0, open=0, net_pnl=Decimal(0)),
    ]
    assert len(trades(database_url)) == 2


def test_a_failed_rebuild_undoes_the_import(
    database_url: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    api = client(database_url)
    path = connect(api)
    fills = fills_in(api, path)

    def fail(*_: object) -> None:
        raise RuntimeError("broken builder")

    monkeypatch.setattr(rebuild, "build_trades", fail)

    with pytest.raises(RuntimeError, match="broken builder"):
        send(api, path, fills)

    assert row_counts(database_url) == (0, 0, 0)
    assert trades(database_url) == []


@pytest.mark.parametrize(
    ("query", "erased"), [("", False), ("?erase_trades=true", True)], ids=["keep", "erase"]
)
def test_deleting_a_connection_and_its_trades(query: str, erased: bool, database_url: str) -> None:
    api, doomed = imported(database_url, wire(0, "buy"), wire(10, "sell"))
    add_events(database_url, ("funding", "-1", 5))
    run_rebuild(database_url)
    kept = connect(api, "Kept")
    counts(send(api, kept, [wire(0, "buy")]))

    assert api.delete(doomed + query, headers=BEARER).status_code == 204

    with database(database_url) as db:
        stored = [
            db.scalar(select(func.count()).select_from(table))
            for table in (Trade, TradeFill, CashEvent)
        ]
        nicknames = set(
            db.scalars(
                select(Connection.nickname).join(Trade, Trade.connection_id == Connection.id)
            )
        )
    assert stored == ([1, 1, 0] if erased else [2, 3, 1])
    assert nicknames == ({"Kept"} if erased else {"Main", "Kept"})


def test_the_rebuild_command(
    database_url: str, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    api, path = imported(database_url, wire(0, "buy"), wire(10, "sell", price="110.50"))
    monkeypatch.setenv("ENVIRONMENT", "development")
    monkeypatch.setenv("DATABASE_URL", database_url)

    main(["rebuild-trades"])

    assert capsys.readouterr().out == (
        "Main: 1 closed, 0 open, net PnL 10.5\nRebuilt 1 connection(s).\n"
    )


def test_the_rebuild_command_needs_a_database(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("DATABASE_URL", raising=False)

    with pytest.raises(SystemExit, match="DATABASE_URL"):
        main(["rebuild-trades"])
