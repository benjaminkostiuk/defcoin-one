import csv
import io
from datetime import datetime
from decimal import Decimal
from typing import Annotated, Any, Literal, get_args

from fastapi import APIRouter, Query, Request, Response
from sqlalchemy import ColumnElement

from app.api.schemas import TradeStatus
from app.api.trades import DateFilters, Order, ScopeFilters, SortField, trade_fields, trade_rows
from app.core.errors import error_responses
from app.core.numbers import plain_decimal
from app.db.session import database_session
from app.trades.journal import EASTERN
from app.trades.view import TRADE_VIEW

router = APIRouter(tags=["export"])

# Each column and, where it differs, the value of `trade_fields` it comes from.
Column = Literal[
    "id",
    "connection",
    "asset",
    "contract_type",
    "direction",
    "status",
    "close_reason",
    "opened_at",
    "closed_at",
    "duration_seconds",
    "size",
    "open_price",
    "close_price",
    "stop_loss",
    "stop_loss_source",
    "take_profit",
    "take_profit_source",
    "initial_risk",
    "gross_pnl",
    "fees",
    "funding",
    "net_pnl",
    "net_pnl_source",
    "pnl_pct",
    "pnl_pct_source",
    "return_on_margin_pct",
    "return_on_margin_pct_source",
    "return_on_equity_pct",
    "return_on_equity_pct_source",
    "r_multiple",
    "r_multiple_source",
    "expected_rr",
    "expected_rr_source",
    "outcome",
    "review_flags",
    "strategy",
    "mistakes",
    "went_well",
    "notes_md",
]
COLUMNS: tuple[Column, ...] = get_args(Column)


class CsvResponse(Response):
    media_type = "text/csv"


def safe_text(value: str) -> str:
    """Text a spreadsheet would run as a formula gets a leading apostrophe.

    A "-" followed by a space is left alone, so Markdown lists stay as written.
    """
    formula = value.startswith(("=", "+", "@")) or (
        value.startswith("-") and len(value) > 1 and not value[1].isspace()
    )
    return f"'{value}" if formula else value


def cell(value: object) -> str:
    if value is None:
        return ""
    if isinstance(value, Decimal):
        return plain_decimal(value)
    if isinstance(value, datetime):
        return value.astimezone(EASTERN).isoformat()
    if isinstance(value, list):
        return " ".join(value)
    return safe_text(str(value))


@router.get(
    "/export/trades.csv",
    response_class=CsvResponse,
    responses={
        200: {"content": {"text/csv": {"schema": {"type": "string"}}}},
        **error_responses(503),
    },
)
def export_trades(
    request: Request,
    scope: ScopeFilters,
    dates: DateFilters,
    status: TradeStatus | None = None,
    sort: SortField | None = None,
    order: Order = "desc",
    # Which columns, in this order. All of them when left out.
    columns: Annotated[list[Column] | None, Query(max_length=len(COLUMNS))] = None,
) -> CsvResponse:
    """Every matching trade, not a page of them, with your overrides applied.

    Without `sort`, oldest opened first. Times are ET, with their offset.
    """
    view = TRADE_VIEW.c
    conditions = [*scope, *dates]
    if status is not None:
        conditions.append(view.status == status)
    ordering: list[ColumnElement[Any]] = [view.opened_at, view.id]
    if sort is not None:
        # As the list sorts, so the file reads like the table.
        column = view[sort]
        direction = column.asc() if order == "asc" else column.desc()
        ordering = [direction.nulls_last(), view.opened_at.desc(), view.id.desc()]
    chosen = columns or COLUMNS

    output = io.StringIO()
    writer = csv.writer(output)
    writer.writerow(chosen)
    with database_session(request.app.state.session_factory) as db:
        for row in db.execute(trade_rows().where(*conditions).order_by(*ordering)):
            values = trade_fields(row)
            instrument = values["instrument"]
            values.update(
                connection=values["connection"].nickname,
                asset=instrument.base_asset,
                contract_type=instrument.contract_type,
            )
            writer.writerow([cell(values[name]) for name in chosen])
    return CsvResponse(
        output.getvalue(), headers={"Content-Disposition": 'attachment; filename="trades.csv"'}
    )
