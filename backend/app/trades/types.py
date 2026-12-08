"""What goes into a rebuild and what comes out, with no database involved."""

from dataclasses import dataclass
from datetime import datetime
from decimal import Decimal
from typing import Literal
from uuid import UUID

from app.exchanges.base import FillKind, Side

Direction = Literal["long", "short"]
Role = Literal["open", "close"]
CashKind = Literal["funding", "realized_pnl", "fee"]


@dataclass(frozen=True)
class BuildFill:
    id: UUID
    external_id: str
    side: Side
    kind: FillKind
    quantity: Decimal
    price: Decimal
    fee: Decimal | None
    executed_at: datetime
    sequence: int | None = None


@dataclass(frozen=True)
class BuildEvent:
    id: UUID
    kind: CashKind
    # Negative means paid out.
    amount: Decimal
    asset: str
    occurred_at: datetime


@dataclass(frozen=True)
class Allocation:
    """The part of one fill that belongs to one trade."""

    fill: BuildFill
    role: Role
    quantity: Decimal
    fee: Decimal | None


@dataclass(frozen=True)
class Cycle:
    """The fills from a flat position until it is flat again, or until the history ends."""

    direction: Direction
    allocations: tuple[Allocation, ...]
    max_size: Decimal
    closed: bool
    review_flags: tuple[str, ...]

    @property
    def opened_at(self) -> datetime:
        return self.allocations[0].fill.executed_at

    @property
    def closed_at(self) -> datetime | None:
        return self.allocations[-1].fill.executed_at if self.closed else None


@dataclass(frozen=True)
class BuiltTrade:
    direction: Direction
    status: Literal["open", "closed"]
    close_reason: FillKind | None
    opened_at: datetime
    closed_at: datetime | None
    max_size: Decimal
    open_price: Decimal
    close_price: Decimal | None
    open_value: Decimal
    gross_pnl: Decimal | None
    fees: Decimal
    funding: Decimal
    net_pnl: Decimal | None
    estimated_stop_loss: Decimal | None
    estimated_take_profit: Decimal | None
    review_flags: tuple[str, ...]
    allocations: tuple[Allocation, ...]


@dataclass(frozen=True)
class BuildResult:
    # Oldest first.
    trades: list[BuiltTrade]
    # Cash event ID to the position of its trade in `trades`. Unassigned events are absent.
    assignments: dict[UUID, int]
