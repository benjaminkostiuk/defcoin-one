from collections.abc import Sequence
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from uuid import UUID, uuid4

import pytest

from app.core.numbers import plain_decimal
from app.exchanges.base import FillKind, Side
from app.trades.builder import INCOMPLETE_HISTORY, build_trades
from app.trades.types import BuildEvent, BuildFill, BuiltTrade, CashKind

START = datetime(2026, 1, 5, 14, 0, tzinfo=UTC)


def at(minute: float) -> datetime:
    return START + timedelta(minutes=minute)


def fill(
    minute: float,
    side: Side,
    quantity: str,
    price: str = "100",
    *,
    fee: str | None = None,
    kind: FillKind = "trade",
    external_id: str | None = None,
    sequence: int | None = None,
) -> BuildFill:
    return BuildFill(
        id=uuid4(),
        external_id=external_id or f"{minute}-{side}-{quantity}",
        side=side,
        kind=kind,
        quantity=Decimal(quantity),
        price=Decimal(price),
        fee=None if fee is None else Decimal(fee),
        executed_at=at(minute),
        sequence=sequence,
    )


def event(minute: float, kind: CashKind, amount: str, asset: str = "USD") -> BuildEvent:
    return BuildEvent(uuid4(), kind, Decimal(amount), asset, at(minute))


def build(fills: Sequence[BuildFill], events: Sequence[BuildEvent] = ()) -> list[BuiltTrade]:
    return build_trades(fills, events, "USD").trades


def text(value: Decimal | None) -> str | None:
    return None if value is None else plain_decimal(value)


def shape(trade: BuiltTrade) -> tuple[str | None, ...]:
    """Direction, status, size, open price, close price, gross PnL."""
    return (
        trade.direction,
        trade.status,
        text(trade.max_size),
        text(trade.open_price),
        text(trade.close_price),
        text(trade.gross_pnl),
    )


@pytest.mark.parametrize(
    ("fills", "expected"),
    [
        pytest.param([], [], id="nothing"),
        pytest.param(
            [fill(0, "buy", "1", "100"), fill(1, "sell", "1", "110")],
            [("long", "closed", "1", "100", "110", "10")],
            id="long",
        ),
        pytest.param(
            [fill(0, "sell", "1", "100"), fill(1, "buy", "1", "90")],
            [("short", "closed", "1", "100", "90", "10")],
            id="short",
        ),
        pytest.param(
            [fill(0, "sell", "2", "100"), fill(1, "buy", "2", "103")],
            [("short", "closed", "2", "100", "103", "-6")],
            id="losing short",
        ),
        pytest.param(
            [
                fill(0, "buy", "1", "100"),
                fill(1, "buy", "3", "104"),
                fill(2, "sell", "2", "110"),
                fill(3, "sell", "2", "90"),
            ],
            [("long", "closed", "4", "103", "100", "-12")],
            id="scaled in and out",
        ),
        pytest.param(
            [fill(0, "buy", "2"), fill(1, "sell", "1"), fill(2, "buy", "0.5")],
            [("long", "open", "2", "100", "100", None)],
            id="size is the largest held",
        ),
        pytest.param(
            [fill(0, "buy", "2", "100")],
            [("long", "open", "2", "100", None, None)],
            id="nothing closed yet",
        ),
        pytest.param(
            [fill(0, "buy", "2", "100"), fill(1, "sell", "1", "110")],
            [("long", "open", "2", "100", "110", None)],
            id="partly closed",
        ),
        pytest.param(
            [fill(0, "buy", "1", "100"), fill(1, "sell", "3", "110"), fill(2, "buy", "2", "100")],
            [
                ("long", "closed", "1", "100", "110", "10"),
                ("short", "closed", "2", "110", "100", "20"),
            ],
            id="flip",
        ),
        pytest.param(
            [
                fill(0, "buy", "1", "100"),
                fill(1, "sell", "1", "101"),
                fill(2, "sell", "1", "105"),
            ],
            [
                ("long", "closed", "1", "100", "101", "1"),
                ("short", "open", "1", "105", None, None),
            ],
            id="flat then a new trade",
        ),
    ],
)
def test_replay(fills: list[BuildFill], expected: list[tuple[str | None, ...]]) -> None:
    # The order they arrive in must not matter.
    trades = build(fills[::-1])

    assert [shape(trade) for trade in trades] == expected


@pytest.mark.parametrize(
    ("fee", "shares"),
    [
        ("1", ["0.333333333333333333", "0.666666666666666667"]),
        ("-3", ["-1", "-2"]),
        (None, [None, None]),
    ],
)
def test_a_flip_splits_the_fill_and_its_fee(fee: str | None, shares: list[str | None]) -> None:
    flip = fill(1, "sell", "3", "110", fee=fee)

    closed, opened = build([fill(0, "buy", "1"), flip])

    parts = [closed.allocations[-1], opened.allocations[0]]
    assert [part.fill.id for part in parts] == [flip.id, flip.id]
    assert [(part.role, text(part.quantity)) for part in parts] == [("close", "1"), ("open", "2")]
    assert [text(part.fee) for part in parts] == shares
    assert closed.closed_at == opened.opened_at == flip.executed_at
    assert closed.fees + opened.fees == Decimal(fee or 0)


@pytest.mark.parametrize(
    ("kind", "status", "close_reason"),
    [
        ("trade", "closed", "trade"),
        ("liquidation", "closed", "liquidation"),
        ("settlement", "closed", "settlement"),
    ],
)
def test_how_a_trade_closed(kind: FillKind, status: str, close_reason: str) -> None:
    [trade] = build([fill(0, "buy", "2"), fill(1, "sell", "1"), fill(2, "sell", "1", kind=kind)])

    assert (trade.status, trade.close_reason, trade.closed_at) == (status, close_reason, at(2))
    assert trade.review_flags == ()


@pytest.mark.parametrize(
    ("fills", "flagged"),
    [
        pytest.param([fill(0, "sell", "1", kind="liquidation")], [True], id="opens"),
        pytest.param(
            [fill(0, "sell", "1"), fill(1, "sell", "1", kind="settlement")], [True], id="adds"
        ),
        pytest.param(
            [fill(0, "buy", "1"), fill(1, "sell", "2", kind="liquidation")],
            [False, True],
            id="flips",
        ),
        pytest.param(
            [fill(0, "buy", "2"), fill(1, "sell", "1", kind="liquidation")],
            [False],
            id="reduces",
        ),
    ],
)
def test_a_forced_close_that_grows_a_position_is_flagged(
    fills: list[BuildFill], flagged: list[bool]
) -> None:
    trades = build(fills)

    assert [trade.review_flags == (INCOMPLETE_HISTORY,) for trade in trades] == flagged


@pytest.mark.parametrize(
    ("first", "second"),
    [
        pytest.param({"sequence": 1, "external_id": "b"}, {"sequence": 2, "external_id": "a"}),
        pytest.param({"sequence": 9, "external_id": "b"}, {"sequence": None, "external_id": "a"}),
        pytest.param(
            {"sequence": None, "external_id": "a"}, {"sequence": None, "external_id": "b"}
        ),
    ],
    ids=["sequence", "a blank sequence is last", "external ID"],
)
def test_fills_at_one_instant(first: dict[str, object], second: dict[str, object]) -> None:
    buy = fill(0, "buy", "1", **first)  # type: ignore[arg-type]
    sell = fill(0, "sell", "1", **second)  # type: ignore[arg-type]

    [trade] = build([sell, buy])

    assert (trade.direction, trade.status) == ("long", "closed")


@pytest.mark.parametrize(
    ("fills", "open_price", "gross_pnl"),
    [
        pytest.param(
            [
                fill(0, "buy", "3", "12345678901234567.123456789012345678"),
                fill(1, "sell", "3", "12345678901234567.123456789012345679"),
            ],
            "12345678901234567.123456789012345678",
            "0.000000000000000003",
            id="more than 28 digits",
        ),
        pytest.param(
            [fill(0, "buy", "1", "100"), fill(1, "buy", "2", "101"), fill(2, "sell", "3", "101")],
            "100.666666666666666667",
            "1",
            id="a repeating average",
        ),
        pytest.param(
            [
                fill(0, "buy", "0.000000000000000001", "50000"),
                fill(1, "sell", "0.000000000000000001", "50001"),
            ],
            "50000",
            "0.000000000000000001",
            id="the smallest quantity",
        ),
    ],
)
def test_arithmetic_is_exact(fills: list[BuildFill], open_price: str, gross_pnl: str) -> None:
    [trade] = build(fills)

    assert (text(trade.open_price), text(trade.gross_pnl)) == (open_price, gross_pnl)


# Buys 1 at 100 and sells it at 110 ten minutes later, for a gross profit of 10.
@pytest.mark.parametrize(
    ("buy_fee", "sell_fee", "events", "fees", "funding", "net_pnl"),
    [
        pytest.param(None, None, [], "0", "0", "10", id="no records means zero"),
        pytest.param("0.1", "0.2", [], "0.3", "0", "9.7", id="fees on fills"),
        pytest.param("0.1", None, [], "0.1", "0", "9.9", id="an unknown fee adds nothing"),
        pytest.param("-0.1", None, [], "-0.1", "0", "10.1", id="a rebate on a fill"),
        pytest.param(None, None, [event(0, "fee", "-0.5")], "0.5", "0", "9.5", id="a fee event"),
        pytest.param(None, None, [event(5, "fee", "0.5")], "-0.5", "0", "10.5", id="a rebate"),
        pytest.param(
            "0.1", None, [event(10, "fee", "-0.5")], "0.6", "0", "9.4", id="fill and event"
        ),
        pytest.param(None, None, [event(5, "funding", "-2")], "0", "-2", "8", id="funding paid"),
        pytest.param(
            None,
            None,
            [event(3, "funding", "2"), event(6, "funding", "-0.5")],
            "0",
            "1.5",
            "11.5",
            id="funding summed",
        ),
        pytest.param(
            None, None, [event(5, "realized_pnl", "10")], "0", "0", "10", id="realized PnL"
        ),
        pytest.param(
            None, None, [event(5, "funding", "-2", "EUR")], "0", "0", "10", id="another asset"
        ),
    ],
)
def test_fees_and_funding(
    buy_fee: str | None,
    sell_fee: str | None,
    events: list[BuildEvent],
    fees: str,
    funding: str,
    net_pnl: str,
) -> None:
    fills = [fill(0, "buy", "1", "100", fee=buy_fee), fill(10, "sell", "1", "110", fee=sell_fee)]

    [trade] = build(fills, events)

    assert (text(trade.fees), text(trade.funding), text(trade.net_pnl)) == (fees, funding, net_pnl)
    assert text(trade.gross_pnl) == "10"


def test_an_open_trade_shows_its_costs_so_far() -> None:
    events = [event(0, "fee", "-0.5"), event(60, "funding", "-0.25")]

    [trade] = build([fill(0, "buy", "1")], events)

    assert (text(trade.fees), text(trade.funding)) == ("0.5", "-0.25")
    assert (trade.gross_pnl, trade.net_pnl) == (None, None)


# One trade from minute 0 to 10, flipped into one ending at 20, then one still open from 30.
@pytest.mark.parametrize(
    ("minute", "trade"),
    [
        (-1, None),
        (0, 0),
        (5, 0),
        (10, 0),
        (10.5, 1),
        (20, 1),
        (25, None),
        (30, 2),
        (5000, 2),
    ],
)
@pytest.mark.parametrize("kind", ["fee", "funding"])
def test_which_trade_an_event_belongs_to(kind: CashKind, minute: float, trade: int | None) -> None:
    fills = [
        fill(0, "buy", "1"),
        fill(10, "sell", "2"),
        fill(20, "buy", "1"),
        fill(30, "buy", "1"),
    ]
    cost = event(minute, kind, "-1")

    result = build_trades(fills, [cost], "USD")

    assert result.assignments == ({} if trade is None else {cost.id: trade})
    paid = [bool(each.fees or each.funding) for each in result.trades]
    assert paid == [index == trade for index in range(3)]


def test_events_without_any_trade_are_unassigned() -> None:
    assignments: dict[UUID, int] = build_trades([], [event(0, "fee", "-1")], "USD").assignments

    assert assignments == {}


@pytest.mark.parametrize(
    ("entry", "exit_side", "exits", "stop_loss", "take_profit"),
    [
        pytest.param("buy", "sell", ["105", "110"], None, "110", id="long profit"),
        pytest.param("buy", "sell", ["95", "90"], "90", None, id="long loss"),
        pytest.param("sell", "buy", ["95", "90"], None, "90", id="short profit"),
        pytest.param("sell", "buy", ["105", "110"], "110", None, id="short loss"),
        pytest.param("buy", "sell", ["90", "130"], None, "130", id="mixed exits, profit"),
        pytest.param("buy", "sell", ["95", "105"], None, None, id="break-even"),
    ],
)
def test_estimated_levels(
    entry: Side, exit_side: Side, exits: list[str], stop_loss: str | None, take_profit: str | None
) -> None:
    fills = [fill(0, entry, "2", "100")]
    fills += [fill(index, exit_side, "1", price) for index, price in enumerate(exits, start=1)]

    [trade] = build(fills)

    assert text(trade.estimated_stop_loss) == stop_loss
    assert text(trade.estimated_take_profit) == take_profit


@pytest.mark.parametrize(
    ("fills", "stop_loss"),
    [
        pytest.param(
            [fill(0, "buy", "1", "100"), fill(1, "sell", "1", "101", fee="2")],
            "101",
            id="fees turn a gross profit into a loss",
        ),
        pytest.param(
            [fill(0, "buy", "2", "100"), fill(1, "sell", "1", "90")],
            None,
            id="an open trade has none",
        ),
    ],
)
def test_estimates_follow_net_pnl(fills: list[BuildFill], stop_loss: str | None) -> None:
    [trade] = build(fills)

    assert text(trade.estimated_stop_loss) == stop_loss
    assert trade.estimated_take_profit is None
