from collections.abc import Sequence
from decimal import Decimal

from app.trades.types import Direction


def estimated_levels(
    direction: Direction, net_pnl: Decimal | None, exit_prices: Sequence[Decimal]
) -> tuple[Decimal | None, Decimal | None]:
    """The estimated (stop loss, take profit) of a trade, from the prices it was exited at.

    A profit gives a take profit at the best exit; a loss gives a stop at the worst one.
    An open trade (no net PnL yet) or an exact break-even gives neither.
    """
    if not net_pnl:
        return None, None
    # Higher is better for the exits of a long, and worse for those of a short.
    if net_pnl > 0:
        return None, max(exit_prices) if direction == "long" else min(exit_prices)
    return min(exit_prices) if direction == "long" else max(exit_prices), None
