from collections.abc import Sequence
from typing import Any, Literal, NamedTuple
from uuid import UUID

from sqlalchemy import insert, select, update
from sqlalchemy.dialects.postgresql import insert as upsert
from sqlalchemy.orm import Session

from app.db.models import Connection, Fill, Instrument, SyncRun
from app.exchanges.base import NormalizedFill, NormalizedInstrument
from app.trades.rebuild import rebuild_trades

Comparison = Literal["new", "duplicate", "changed"]


def compared_values(fill: NormalizedFill) -> tuple[object, ...]:
    """Everything that makes a stored fill out of date if it differs."""
    return (
        fill.instrument.native_key,
        fill.side,
        fill.kind,
        fill.quantity,
        fill.price,
        fill.fee,
        fill.liquidation_trigger_price,
        fill.executed_at,
    )


def conflicting_ids(fills: Sequence[NormalizedFill]) -> set[str]:
    """IDs that appear more than once with different values, so none of them can be trusted."""
    first: dict[str, tuple[object, ...]] = {}
    conflicts = set()
    for fill in fills:
        values = compared_values(fill)
        if first.setdefault(fill.external_id, values) != values:
            conflicts.add(fill.external_id)
    return conflicts


class StoredFill(NamedTuple):
    id: UUID
    instrument_id: UUID
    # In the order of `compared_values`.
    values: tuple[object, ...]


def stored_fills(db: Session, connection_id: UUID, external_ids: set[str]) -> dict[str, StoredFill]:
    """By external ID."""
    rows = db.execute(
        select(
            Fill.external_id,
            Fill.id,
            Fill.instrument_id,
            Instrument.native_key,
            Fill.side,
            Fill.kind,
            Fill.quantity,
            Fill.price,
            Fill.fee,
            Fill.liquidation_trigger_price,
            Fill.executed_at,
        )
        .join(Instrument, Instrument.id == Fill.instrument_id)
        .where(Fill.connection_id == connection_id, Fill.external_id.in_(external_ids))
    )
    return {row[0]: StoredFill(row[1], row[2], tuple(row[3:])) for row in rows}


def classify(fills: Sequence[NormalizedFill], stored: dict[str, StoredFill]) -> list[Comparison]:
    """What importing each fill would do. A repeat within `fills` counts as a duplicate."""
    seen: set[str] = set()
    labels: list[Comparison] = []
    for fill in fills:
        if fill.external_id in seen:
            labels.append("duplicate")
        elif fill.external_id not in stored:
            labels.append("new")
        elif stored[fill.external_id].values == compared_values(fill):
            labels.append("duplicate")
        else:
            labels.append("changed")
        seen.add(fill.external_id)
    return labels


def instrument_ids(
    db: Session, exchange: str, instruments: set[NormalizedInstrument]
) -> dict[str, UUID]:
    """By native key, creating the missing ones. An existing instrument is left as it is."""
    # Sorted, so two imports adding the same instruments cannot deadlock.
    for instrument in sorted(instruments, key=lambda item: item.native_key):
        db.execute(
            upsert(Instrument)
            .values(exchange=exchange, **instrument.model_dump())
            .on_conflict_do_nothing(index_elements=[Instrument.exchange, Instrument.native_key])
        )
    keys = {instrument.native_key for instrument in instruments}
    rows = db.execute(
        select(Instrument.native_key, Instrument.id).where(
            Instrument.exchange == exchange, Instrument.native_key.in_(keys)
        )
    )
    return {native_key: instrument_id for native_key, instrument_id in rows}


def write_fills(
    db: Session, connection: Connection, run: SyncRun, fills: Sequence[NormalizedFill]
) -> None:
    """Add new fills, update changed ones, record the counts on `run` and rebuild trades.

    The caller owns the transaction, holds a lock on the connection row, has already flushed
    `run`, and has refused `conflicting_ids`.
    """
    instruments = instrument_ids(db, connection.exchange, {fill.instrument for fill in fills})
    stored = stored_fills(db, connection.id, {fill.external_id for fill in fills})
    inserts: list[dict[str, Any]] = []
    updates: list[dict[str, Any]] = []
    # Instruments whose trades are now out of date.
    touched: set[UUID] = set()
    for fill, label in zip(fills, classify(fills, stored), strict=True):
        if label == "duplicate":
            continue
        values = {
            **fill.model_dump(exclude={"instrument"}),
            "instrument_id": instruments[fill.instrument.native_key],
            "source": run.method,
            "sync_run_id": run.id,
        }
        touched.add(instruments[fill.instrument.native_key])
        if label == "new":
            inserts.append({**values, "connection_id": connection.id})
        else:
            before = stored[fill.external_id]
            # A corrected fill can leave one instrument for another.
            touched.add(before.instrument_id)
            updates.append({**values, "id": before.id})
    if inserts:
        db.execute(insert(Fill), inserts)
    if updates:
        db.execute(update(Fill), updates)
    run.added = len(inserts)
    run.updated = len(updates)
    run.skipped = len(fills) - len(inserts) - len(updates)
    if touched:
        rebuild_trades(db, connection, touched)
