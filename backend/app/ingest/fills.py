"""Compare fills with what is stored, and write them. CSV import and, later, sync use this."""

from collections.abc import Sequence
from typing import Any, Literal
from uuid import UUID

from sqlalchemy import insert, select, update
from sqlalchemy.dialects.postgresql import insert as upsert
from sqlalchemy.orm import Session

from app.db.models import Connection, Fill, Instrument, SyncRun
from app.exchanges.base import NormalizedFill, NormalizedInstrument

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


def stored_fills(
    db: Session, connection_id: UUID, external_ids: set[str]
) -> dict[str, tuple[UUID, tuple[object, ...]]]:
    """By external ID: the row's ID, and its values in the order of `compared_values`."""
    rows = db.execute(
        select(
            Fill.external_id,
            Fill.id,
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
    return {row[0]: (row[1], tuple(row[2:])) for row in rows}


def classify(
    fills: Sequence[NormalizedFill], stored: dict[str, tuple[UUID, tuple[object, ...]]]
) -> list[Comparison]:
    """What importing each fill would do. A repeat within `fills` counts as a duplicate."""
    seen: set[str] = set()
    labels: list[Comparison] = []
    for fill in fills:
        if fill.external_id in seen:
            labels.append("duplicate")
        elif fill.external_id not in stored:
            labels.append("new")
        elif stored[fill.external_id][1] == compared_values(fill):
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
    """Add new fills, update changed ones, and record the counts on `run`.

    The caller owns the transaction, holds a lock on the connection row, has already flushed
    `run`, and has refused `conflicting_ids`.
    """
    instruments = instrument_ids(db, connection.exchange, {fill.instrument for fill in fills})
    stored = stored_fills(db, connection.id, {fill.external_id for fill in fills})
    inserts: list[dict[str, Any]] = []
    updates: list[dict[str, Any]] = []
    for fill, label in zip(fills, classify(fills, stored), strict=True):
        if label == "duplicate":
            continue
        values = {
            **fill.model_dump(exclude={"instrument"}),
            "instrument_id": instruments[fill.instrument.native_key],
            "source": run.method,
            "sync_run_id": run.id,
        }
        if label == "new":
            inserts.append({**values, "connection_id": connection.id})
        else:
            updates.append({**values, "id": stored[fill.external_id][0]})
    if inserts:
        db.execute(insert(Fill), inserts)
    if updates:
        db.execute(update(Fill), updates)
    run.added = len(inserts)
    run.updated = len(updates)
    run.skipped = len(fills) - len(inserts) - len(updates)
