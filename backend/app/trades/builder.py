"""Fills and cash events of one connection and instrument, turned into trades."""

from collections.abc import Sequence
from datetime import datetime
from decimal import Decimal, localcontext

from app.trades.calculations import EXACT, ZERO, assign_events, rounded, trade_values
from app.trades.estimates import estimated_levels
from app.trades.types import (
    Allocation,
    BuildEvent,
    BuildFill,
    BuildResult,
    BuiltTrade,
    Cycle,
    Direction,
)

INCOMPLETE_HISTORY = "incomplete_history"


def build_order(fill: BuildFill) -> tuple[datetime, bool, int, str]:
    """Time, then sequence with blanks last, then external ID."""
    return (fill.executed_at, fill.sequence is None, fill.sequence or 0, fill.external_id)


class Position:
    """A trade still being filled."""

    def __init__(self, direction: Direction) -> None:
        self.direction = direction
        self.size = ZERO
        self.max_size = ZERO
        self.allocations: list[Allocation] = []
        self.review_flags: set[str] = set()

    def add(self, fill: BuildFill, quantity: Decimal, fee: Decimal | None) -> None:
        self.allocations.append(Allocation(fill, "open", quantity, fee))
        self.size += quantity
        self.max_size = max(self.max_size, self.size)
        # A forced close never grows a position, so earlier fills must be missing.
        if fill.kind != "trade":
            self.review_flags.add(INCOMPLETE_HISTORY)

    def reduce(self, fill: BuildFill, quantity: Decimal, fee: Decimal | None) -> None:
        self.allocations.append(Allocation(fill, "close", quantity, fee))
        self.size -= quantity

    def cycle(self) -> Cycle:
        return Cycle(
            direction=self.direction,
            allocations=tuple(self.allocations),
            max_size=self.max_size,
            closed=not self.size,
            review_flags=tuple(sorted(self.review_flags)),
        )


def split_fee(fee: Decimal | None, part: Decimal, whole: Decimal) -> tuple[Decimal | None, ...]:
    """The fee of the first `part` of a fill and of the rest. The two always add up."""
    if fee is None:
        return None, None
    first = rounded(fee * part / whole)
    return first, fee - first


def replay(fills: Sequence[BuildFill]) -> list[Cycle]:
    """Walk the position from flat. A fill that flips it is split between two trades."""
    cycles: list[Cycle] = []
    position: Position | None = None
    for fill in sorted(fills, key=build_order):
        direction: Direction = "long" if fill.side == "buy" else "short"
        if position is None:
            position = Position(direction)
        if position.direction == direction:
            position.add(fill, fill.quantity, fill.fee)
            continue
        closing = min(fill.quantity, position.size)
        rest = fill.quantity - closing
        closing_fee, rest_fee = (
            split_fee(fill.fee, closing, fill.quantity) if rest else (fill.fee, None)
        )
        position.reduce(fill, closing, closing_fee)
        if not position.size:
            cycles.append(position.cycle())
            position = None
        if rest:
            position = Position(direction)
            position.add(fill, rest, rest_fee)
    if position is not None:
        cycles.append(position.cycle())
    return cycles


def summarize(cycle: Cycle, events: Sequence[BuildEvent]) -> BuiltTrade:
    values = trade_values(cycle, events)
    exits = [part.fill.price for part in cycle.allocations if part.role == "close"]
    stop_loss, take_profit = estimated_levels(cycle.direction, values.net_pnl, exits)
    return BuiltTrade(
        direction=cycle.direction,
        status="closed" if cycle.closed else "open",
        close_reason=cycle.allocations[-1].fill.kind if cycle.closed else None,
        opened_at=cycle.opened_at,
        closed_at=cycle.closed_at,
        max_size=cycle.max_size,
        open_price=values.open_price,
        close_price=values.close_price,
        open_value=values.open_value,
        gross_pnl=values.gross_pnl,
        fees=values.fees,
        funding=values.funding,
        net_pnl=values.net_pnl,
        estimated_stop_loss=stop_loss,
        estimated_take_profit=take_profit,
        review_flags=cycle.review_flags,
        allocations=cycle.allocations,
    )


def build_trades(
    fills: Sequence[BuildFill], events: Sequence[BuildEvent], settle_asset: str
) -> BuildResult:
    with localcontext(EXACT):
        cycles = replay(fills)
        assignments = assign_events(cycles, events, settle_asset)
        assigned: list[list[BuildEvent]] = [[] for _ in cycles]
        for event in events:
            if event.id in assignments:
                assigned[assignments[event.id]].append(event)
        trades = [summarize(cycle, own) for cycle, own in zip(cycles, assigned, strict=True)]
    return BuildResult(trades=trades, assignments=assignments)
