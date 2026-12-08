"""Bring the stored trades in step with the stored fills and cash events."""

from collections import defaultdict
from collections.abc import Collection, Iterator
from dataclasses import asdict, dataclass
from decimal import Decimal
from typing import Any, cast
from uuid import UUID, uuid4

from sqlalchemy import delete, func, insert, select, update
from sqlalchemy.orm import Session, sessionmaker

from app.db.models import CashEvent, Connection, Fill, Instrument, Trade, TradeFill
from app.trades.builder import build_trades
from app.trades.matching import Footprint, match_trades
from app.trades.types import BuildEvent, BuildFill, BuiltTrade, CashKind, Role


def load_fills(
    db: Session, connection_id: UUID, instrument_ids: Collection[UUID]
) -> defaultdict[UUID, list[BuildFill]]:
    """By instrument."""
    rows = db.execute(
        select(
            Fill.instrument_id,
            Fill.id,
            Fill.external_id,
            Fill.side,
            Fill.kind,
            Fill.quantity,
            Fill.price,
            Fill.fee,
            Fill.executed_at,
            Fill.sequence,
        ).where(Fill.connection_id == connection_id, Fill.instrument_id.in_(instrument_ids))
    )
    fills: defaultdict[UUID, list[BuildFill]] = defaultdict(list)
    for instrument_id, *values in rows:
        fills[instrument_id].append(BuildFill(*values))
    return fills


def rebuild_trades(db: Session, connection: Connection, instrument_ids: Collection[UUID]) -> None:
    """Replay these instruments from their first fill and store the result.

    A trade that is still there keeps its ID. The caller owns the transaction and holds a lock
    on the connection row. Where a fill moved between instruments, pass both.
    """
    in_scope = (Trade.connection_id == connection.id, Trade.instrument_id.in_(instrument_ids))
    settle_assets = {
        instrument_id: asset
        for instrument_id, asset in db.execute(
            select(Instrument.id, Instrument.settle_asset).where(Instrument.id.in_(instrument_ids))
        )
    }
    fills = load_fills(db, connection.id, instrument_ids)

    events: defaultdict[UUID, list[BuildEvent]] = defaultdict(list)
    assigned_before: dict[UUID, UUID | None] = {}
    for row in db.execute(
        select(CashEvent).where(
            CashEvent.connection_id == connection.id,
            CashEvent.instrument_id.in_(instrument_ids),
        )
    ).scalars():
        assert row.instrument_id is not None  # noqa: S101 (the query matches on it)
        kind = cast(CashKind, row.kind)
        events[row.instrument_id].append(
            BuildEvent(row.id, kind, row.amount, row.asset, row.occurred_at)
        )
        assigned_before[row.id] = row.trade_id

    old = db.execute(
        select(Trade.id, Trade.opened_at).where(*in_scope).order_by(Trade.opened_at, Trade.id)
    ).all()
    old_parts: defaultdict[UUID, set[tuple[UUID, Role]]] = defaultdict(set)
    for trade_id, fill_id, role in db.execute(
        select(TradeFill.trade_id, TradeFill.fill_id, TradeFill.role)
        .join(Trade, Trade.id == TradeFill.trade_id)
        .where(*in_scope)
    ):
        old_parts[trade_id].add((fill_id, cast(Role, role)))

    built: list[tuple[UUID, BuiltTrade]] = []
    assignments: dict[UUID, int] = {}
    for instrument_id in sorted(instrument_ids):
        result = build_trades(
            fills[instrument_id], events[instrument_id], settle_assets[instrument_id]
        )
        assignments.update(
            {event_id: len(built) + index for event_id, index in result.assignments.items()}
        )
        built.extend((instrument_id, trade) for trade in result.trades)

    matching = match_trades(
        [Footprint(row.opened_at, frozenset(old_parts[row.id])) for row in old],
        [
            Footprint(
                trade.opened_at,
                frozenset((part.fill.id, part.role) for part in trade.allocations),
            )
            for _, trade in built
        ],
    )
    ids = [
        old[matching.kept[index]].id if index in matching.kept else uuid4()
        for index in range(len(built))
    ]

    db.execute(
        delete(TradeFill).where(TradeFill.trade_id.in_(select(Trade.id).where(*in_scope))),
        execution_options={"synchronize_session": False},
    )
    # Only one trade per instrument may be open, and Postgres checks that row by row. Close
    # them all first, so the new open one can be written in any order.
    db.execute(update(Trade).where(*in_scope, Trade.status == "open").values(status="closed"))
    # Once journals exist, those of merged trades must move to `matching.heirs` before this.
    gone = {row.id for row in old} - set(ids)
    if gone:
        db.execute(delete(Trade).where(Trade.id.in_(gone)))

    updates: list[dict[str, Any]] = []
    inserts: list[dict[str, Any]] = []
    parts: list[dict[str, Any]] = []
    for index, (trade_id, (instrument_id, trade)) in enumerate(zip(ids, built, strict=True)):
        values = asdict(trade)
        del values["allocations"]
        values.update(
            id=trade_id,
            instrument_id=instrument_id,
            review_flags=list(trade.review_flags),
        )
        if index in matching.kept:
            updates.append(values)
        else:
            inserts.append({**values, "connection_id": connection.id})
        parts.extend(
            {
                "trade_id": trade_id,
                "fill_id": part.fill.id,
                "role": part.role,
                "quantity": part.quantity,
                "fee": part.fee,
            }
            for part in trade.allocations
        )
    if updates:
        db.execute(update(Trade), updates)
    if inserts:
        db.execute(insert(Trade), inserts)
    if parts:
        db.execute(insert(TradeFill), parts)

    targets = {event_id: ids[index] for event_id, index in assignments.items()}
    moved = [
        {"id": event_id, "trade_id": targets.get(event_id)}
        for event_id, before in assigned_before.items()
        if targets.get(event_id) != before
    ]
    if moved:
        db.execute(update(CashEvent), moved)


@dataclass(frozen=True)
class Rebuilt:
    """What one connection holds after a rebuild."""

    nickname: str
    deleted: bool
    closed: int
    open: int
    net_pnl: Decimal


def rebuild_all(factory: sessionmaker[Session]) -> Iterator[Rebuilt]:
    """Every connection, deleted ones included, each in its own transaction."""
    with factory() as db:
        connection_ids = db.scalars(
            select(Connection.id).order_by(Connection.created_at, Connection.id)
        ).all()
    for connection_id in connection_ids:
        with factory() as db, db.begin():
            # The lock makes an import or a delete wait.
            connection = db.scalars(
                select(Connection).where(Connection.id == connection_id).with_for_update()
            ).one()
            instrument_ids = set(
                db.scalars(
                    select(Fill.instrument_id)
                    .where(Fill.connection_id == connection_id)
                    .union(select(Trade.instrument_id).where(Trade.connection_id == connection_id))
                )
            )
            rebuild_trades(db, connection, instrument_ids)
            closed, still_open, net_pnl = db.execute(
                select(
                    func.count().filter(Trade.status == "closed"),
                    func.count().filter(Trade.status == "open"),
                    func.coalesce(func.sum(Trade.net_pnl), 0),
                ).where(Trade.connection_id == connection_id)
            ).one()
            summary = Rebuilt(
                nickname=connection.nickname,
                deleted=connection.deleted_at is not None,
                closed=closed,
                open=still_open,
                net_pnl=Decimal(net_pnl),
            )
        # Reported only once it is committed.
        yield summary
