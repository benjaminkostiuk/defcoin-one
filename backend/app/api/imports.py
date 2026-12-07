"""Two stateless steps: parse a CSV, then import the fills chosen from it."""

from collections import Counter
from uuid import UUID

from fastapi import APIRouter, Request, UploadFile
from sqlalchemy import func

from app.api.connections import live_connection
from app.api.schemas import (
    ImportRequest,
    ImportResponse,
    ParseCounts,
    ParsedItem,
    ParseResponse,
)
from app.core.errors import ApiError, error_responses
from app.db.models import Connection, SyncRun
from app.db.session import database_session
from app.exchanges.base import ExchangeAdapter, ParsedRow, RowError
from app.exchanges.registry import ADAPTERS
from app.ingest.csv_file import MAX_FILE_BYTES, CsvRow, read_rows
from app.ingest.fills import classify, conflicting_ids, stored_fills, write_fills

router = APIRouter(prefix="/connections/{connection_id}", tags=["imports"])


def csv_adapter(connection: Connection) -> ExchangeAdapter:
    adapter = ADAPTERS[connection.exchange]
    if not adapter.capabilities.csv:
        raise ApiError(409, "csv_not_supported", "This exchange has no CSV import")
    return adapter


def parse_one(adapter: ExchangeAdapter, row: CsvRow) -> ParsedRow | str:
    """The parsed row, or why it cannot be read."""
    if row.values is None:
        return "The row does not have one value for each column"
    try:
        return adapter.parse_row(row.values)
    except RowError as error:
        return str(error)


@router.post("/csv/parse", responses=error_responses(403, 404, 409, 413, 503))
def parse_csv(connection_id: UUID, file: UploadFile, request: Request) -> ParseResponse:
    """Read a trades CSV and say what importing each row would do. Writes nothing."""
    with database_session(request.app.state.session_factory) as db:
        adapter = csv_adapter(live_connection(db, connection_id))
        # One byte over the limit is enough to know the file is too large.
        rows = read_rows(file.file.read(MAX_FILE_BYTES + 1), adapter.csv_columns)
        results = [parse_one(adapter, row) for row in rows]
        fills = [result.fill for result in results if isinstance(result, ParsedRow) and result.fill]
        conflicts = conflicting_ids(fills)
        usable = [fill for fill in fills if fill.external_id not in conflicts]
        stored = stored_fills(db, connection_id, {fill.external_id for fill in usable})

    labels = iter(classify(usable, stored))
    items = []
    warnings: dict[str, None] = {}  # a set that keeps its order
    for row, result in zip(rows, results, strict=True):
        if isinstance(result, str):
            item = ParsedItem(line=row.line, status="invalid", fill=None, message=result)
        elif result.fill is None:
            item = ParsedItem(
                line=row.line, status="skipped", fill=None, message=result.skip_reason
            )
        elif result.fill.external_id in conflicts:
            message = "id: another row has this ID with different values"
            item = ParsedItem(line=row.line, status="invalid", fill=None, message=message)
        else:
            item = ParsedItem(line=row.line, status=next(labels), fill=result.fill, message=None)
            if result.warning:
                warnings[result.warning] = None
        items.append(item)
    counts = Counter(item.status for item in items)
    return ParseResponse(
        items=items,
        counts=ParseCounts(
            new=counts["new"],
            duplicate=counts["duplicate"],
            changed=counts["changed"],
            skipped=counts["skipped"],
            invalid=counts["invalid"],
        ),
        warnings=list(warnings),
    )


@router.post("/import", responses=error_responses(403, 404, 409, 413, 503))
def import_fills(connection_id: UUID, body: ImportRequest, request: Request) -> ImportResponse:
    """Store the chosen fills. Ones already stored unchanged are skipped."""
    conflicts = conflicting_ids(body.fills)
    if conflicts:
        message = "Another fill in this request has this ID with different values"
        fields = {
            f"fills.{index}.external_id": message
            for index, fill in enumerate(body.fills)
            if fill.external_id in conflicts
        }
        raise ApiError(422, "invalid_request", "The request is not valid", fields=fields)

    with database_session(request.app.state.session_factory) as db, db.begin():
        # The lock makes a second import, or a delete, wait for this one.
        connection = live_connection(db, connection_id, lock=True)
        csv_adapter(connection)
        run = SyncRun(
            connection_id=connection.id,
            method="csv",
            status="succeeded",
            finished_at=func.clock_timestamp(),
        )
        db.add(run)
        db.flush()
        write_fills(db, connection, run, body.fills)
        db.flush()
        return ImportResponse(
            run_id=run.id, added=run.added, updated=run.updated, skipped=run.skipped
        )
