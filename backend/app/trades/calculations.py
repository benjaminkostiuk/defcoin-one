"""Exact trade arithmetic. Call these inside `localcontext(EXACT)`."""

from bisect import bisect_left
from collections.abc import Sequence
from dataclasses import dataclass
from datetime import UTC, datetime
from decimal import ROUND_HALF_EVEN, Context, Decimal
from uuid import UUID

from app.trades.types import BuildEvent, Cycle

# The default 28 digits would round products and sums of numeric(38,18) values.
EXACT = Context(prec=100)
# The smallest step numeric(38,18) holds.
STEP = Decimal("1e-18")
ZERO = Decimal(0)
# The cash events that are part of a trade's costs. Realized PnL already comes from the fills.
COST_KINDS = ("fee", "funding")


def rounded(value: Decimal) -> Decimal:
    return value.quantize(STEP, rounding=ROUND_HALF_EVEN, context=EXACT)


def total(values: Sequence[Decimal]) -> Decimal:
    return sum(values, ZERO)


def unrealized_pnl(
    direction: str, open_price: Decimal, quantity: Decimal, price: Decimal
) -> Decimal:
    """What the quantity still open has gained or lost at `price`, before fees and funding."""
    difference = (price - open_price) * quantity
    return rounded(difference if direction == "long" else -difference)


def assign_events(
    cycles: Sequence[Cycle], events: Sequence[BuildEvent], settle_asset: str
) -> dict[UUID, int]:
    """Each fee or funding event to the trade open at its time, by position in `cycles`.

    The ends count as inside. When one trade closes as another opens, the closing one wins.
    `cycles` must be in time order.
    """
    never = datetime.max.replace(tzinfo=UTC)
    ends = [cycle.closed_at or never for cycle in cycles]
    assignments = {}
    for event in events:
        if event.kind not in COST_KINDS or event.asset != settle_asset:
            continue
        # The first trade that had not ended yet. A later one cannot have started sooner.
        index = bisect_left(ends, event.occurred_at)
        if index < len(cycles) and cycles[index].opened_at <= event.occurred_at:
            assignments[event.id] = index
    return assignments


@dataclass(frozen=True)
class Values:
    open_price: Decimal
    close_price: Decimal | None
    open_value: Decimal
    gross_pnl: Decimal | None
    fees: Decimal
    funding: Decimal
    net_pnl: Decimal | None


def trade_values(cycle: Cycle, events: Sequence[BuildEvent]) -> Values:
    """The numbers for one trade, from its fills and the cash events assigned to it."""
    opens = [part for part in cycle.allocations if part.role == "open"]
    closes = [part for part in cycle.allocations if part.role == "close"]
    open_value = total([part.fill.price * part.quantity for part in opens])
    close_value = total([part.fill.price * part.quantity for part in closes])
    open_quantity = total([part.quantity for part in opens])
    close_quantity = total([part.quantity for part in closes])

    # Fees are positive when paid, but an event amount is negative when paid.
    fill_fees = total([part.fee for part in cycle.allocations if part.fee is not None])
    fee_events = total([event.amount for event in events if event.kind == "fee"])
    fees = rounded(fill_fees - fee_events)
    funding = rounded(total([event.amount for event in events if event.kind == "funding"]))

    gross_pnl = net_pnl = None
    if cycle.closed:
        # Sell value minus buy value.
        difference = close_value - open_value
        gross_pnl = rounded(difference if cycle.direction == "long" else -difference)
        # From the rounded parts, so the stored columns add up.
        net_pnl = gross_pnl + funding - fees
    return Values(
        open_price=rounded(open_value / open_quantity),
        close_price=rounded(close_value / close_quantity) if closes else None,
        open_value=rounded(open_value),
        gross_pnl=gross_pnl,
        fees=fees,
        funding=funding,
        net_pnl=net_pnl,
    )
