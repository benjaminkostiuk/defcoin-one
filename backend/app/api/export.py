"""Every trade and what you wrote about it, as one CSV file (R-3)."""

import csv
import io
from datetime import datetime
from decimal import Decimal

from fastapi import APIRouter, Request, Response

from app.api.trades import trade_fields, trade_rows
from app.core.errors import error_responses
from app.core.numbers import plain_decimal
from app.db.session import database_session
from app.trades.journal import EASTERN
from app.trades.view import TRADE_VIEW

router = APIRouter(tags=["export"])

# Each column and, where it differs, the value of `trade_fields` it comes from.
COLUMNS = (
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
)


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
def export_trades(request: Request) -> CsvResponse:
    """Oldest first, with your overrides applied. Times are ET, with their offset."""
    view = TRADE_VIEW.c
    output = io.StringIO()
    writer = csv.writer(output)
    writer.writerow(COLUMNS)
    with database_session(request.app.state.session_factory) as db:
        for row in db.execute(trade_rows().order_by(view.opened_at, view.id)):
            values = trade_fields(row)
            instrument = values["instrument"]
            values.update(
                connection=values["connection"].nickname,
                asset=instrument.base_asset,
                contract_type=instrument.contract_type,
            )
            writer.writerow([cell(values[name]) for name in COLUMNS])
    return CsvResponse(
        output.getvalue(), headers={"Content-Disposition": 'attachment; filename="trades.csv"'}
    )
