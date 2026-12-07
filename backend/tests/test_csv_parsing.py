from datetime import UTC, datetime
from decimal import Decimal
from typing import Any

import pytest
from pydantic import ValidationError

from app.core.errors import ApiError
from app.exchanges.base import NormalizedFill, RowError
from app.exchanges.variational import trades_csv
from app.ingest.csv_file import MAX_FILE_BYTES, MAX_ROWS, read_rows

ROW = {
    "id": "00000000-0000-4000-8000-000000000001",
    "created_at": "2026-01-05T14:30:00.100Z",
    "side": "buy",
    "instrument_type": "perpetual_future",
    "underlying": "BTC",
    "price": "50000.000000000000",
    "qty": "0.020000000000",
    "trade_type": "trade",
    "status": "confirmed",
    "liquidation_trigger_price": "",
}
HEADER = ",".join(trades_csv.COLUMNS)
LINE = ",".join(ROW.values())


def parsed(**changes: str) -> NormalizedFill:
    result = trades_csv.parse_row({**ROW, **changes})
    assert result.fill is not None
    return result.fill


def test_a_row_becomes_a_fill() -> None:
    result = trades_csv.parse_row(ROW)

    assert result.warning is None
    assert result.fill is not None
    assert result.fill.model_dump(mode="json") == {
        "external_id": ROW["id"],
        "instrument": {
            "native_key": "perpetual_future:BTC",
            "contract_type": "perpetual_future",
            "base_asset": "BTC",
            "settle_asset": "USD",
        },
        "side": "buy",
        "kind": "trade",
        "quantity": "0.020000000000",
        "price": "50000.000000000000",
        "fee": None,
        "liquidation_trigger_price": None,
        "executed_at": "2026-01-05T14:30:00.100000Z",
    }


@pytest.mark.parametrize(
    "created_at",
    ["2026-01-05T14:30:00.100Z", "2026-01-05T09:30:00.100-05:00", "2026-01-05T14:30:00.1+00:00"],
)
def test_times_are_converted_to_utc(created_at: str) -> None:
    moment = parsed(created_at=created_at).executed_at

    assert moment == datetime(2026, 1, 5, 14, 30, 0, 100_000, tzinfo=UTC)
    assert moment.tzinfo is UTC


@pytest.mark.parametrize(
    ("text", "written"),
    [
        ("0.000000000000000001", "0.000000000000000001"),
        ("99999999999999999999.999999999999999999", "99999999999999999999.999999999999999999"),
        # Zeros past the 18th place lose nothing, so they are accepted.
        ("1.5000000000000000000000", "1.5000000000000000000000"),
        ("1E-7", "0.0000001"),
        ("2E+3", "2000"),
    ],
)
def test_decimals_are_exact(text: str, written: str) -> None:
    fill = parsed(qty=text, price=text)

    assert fill.quantity == Decimal(text)
    assert fill.model_dump(mode="json")["quantity"] == written


@pytest.mark.parametrize("zero", ["0", "0.000", "0E-100", "-0"])
def test_a_price_may_be_zero(zero: str) -> None:
    assert parsed(price=zero).model_dump(mode="json")["price"] == "0"


@pytest.mark.parametrize(
    ("column", "value"),
    [
        ("id", ""),
        ("id", "a\x00b"),
        ("id", "x" * 201),
        ("created_at", ""),
        ("created_at", "2026-01-05T14:30:00"),
        ("created_at", "2026-01-05"),
        ("created_at", "1767623400"),
        ("created_at", "leak-canary"),
        ("created_at", "0001-01-01T00:00:00+05:00"),
        ("side", "Buy"),
        ("side", "leak-canary"),
        ("trade_type", "funding"),
        ("instrument_type", ""),
        ("underlying", ""),
        ("price", ""),
        ("price", "-1"),
        ("price", "leak-canary"),
        ("price", "NaN"),
        ("price", "Infinity"),
        ("price", "1E+20"),
        ("qty", "0"),
        ("qty", "-0.5"),
        ("qty", "0.0000000000000000001"),
        ("liquidation_trigger_price", "leak-canary"),
    ],
)
def test_a_bad_value_names_its_column(column: str, value: str) -> None:
    with pytest.raises(RowError) as error:
        trades_csv.parse_row({**ROW, column: value})

    assert str(error.value).startswith(f"{column}: ")
    assert "leak-canary" not in str(error.value)


@pytest.mark.parametrize("status", ["failed", "pending", "Confirmed", ""])
def test_only_confirmed_rows_make_a_fill(status: str) -> None:
    # Skipped before anything else is read, so a half-empty failed row is not "invalid".
    result = trades_csv.parse_row({**ROW, "status": status, "price": ""})

    assert result.fill is None
    assert result.skip_reason == "status: only confirmed rows are imported"


@pytest.mark.parametrize("kind", ["trade", "liquidation", "settlement"])
def test_kinds_and_trigger_price(kind: str) -> None:
    fill = parsed(trade_type=kind, liquidation_trigger_price="49000.5")

    assert fill.kind == kind
    assert fill.liquidation_trigger_price == Decimal("49000.5")


def test_an_unknown_instrument_type_imports_with_a_warning() -> None:
    result = trades_csv.parse_row({**ROW, "instrument_type": "perpetual_rwa_future"})

    assert result.fill is not None
    assert result.fill.instrument.native_key == "perpetual_rwa_future:BTC"
    assert result.warning == "Unrecognized instrument_type: perpetual_rwa_future"


@pytest.mark.parametrize(
    "value", [{"price": 1.5}, {"quantity": 1}, {"executed_at": 1767623400}, {"extra": "x"}]
)
def test_a_fill_refuses_numbers_and_unknown_fields(value: dict[str, Any]) -> None:
    body = parsed().model_dump(mode="json")

    with pytest.raises(ValidationError):
        NormalizedFill.model_validate({**body, **value})


@pytest.mark.parametrize(
    "content",
    [
        f"{HEADER}\n{LINE}\n",
        f"﻿{HEADER}\r\n{LINE}\r\n",
        # Extra columns and blank lines are ignored.
        f"{HEADER},note\n{LINE},hello\n\n",
    ],
)
def test_readable_files(content: str) -> None:
    [row] = read_rows(content.encode(), trades_csv.COLUMNS)

    assert row.line == 2
    assert row.values is not None
    assert {column: row.values[column] for column in trades_csv.COLUMNS} == ROW


@pytest.mark.parametrize("line", ["only,three,values", f"{LINE},one-too-many"])
def test_a_row_with_the_wrong_number_of_values_is_marked(line: str) -> None:
    rows = read_rows(f"{HEADER}\n{line}\n{LINE}\n".encode(), trades_csv.COLUMNS)

    assert [(row.line, row.values is None) for row in rows] == [(2, True), (3, False)]


def test_a_header_alone_has_no_rows() -> None:
    assert read_rows(f"{HEADER}\n".encode(), trades_csv.COLUMNS) == []


@pytest.mark.parametrize(
    ("content", "status_code", "code"),
    [
        (b"", 422, "invalid_csv"),
        (b"id,side\n1,buy\n", 422, "invalid_csv"),
        (f"{HEADER}\n".encode("utf-16"), 422, "invalid_csv"),
        (b"\x89PNG\r\n\x1a\n\x00", 422, "invalid_csv"),
        (f'{HEADER}\n"unclosed\n'.encode(), 422, "invalid_csv"),
        (b"x" * (MAX_FILE_BYTES + 1), 413, "file_too_large"),
        (f"{HEADER}\n{(LINE + chr(10)) * (MAX_ROWS + 1)}".encode(), 422, "too_many_rows"),
    ],
    ids=["empty", "columns", "utf-16", "binary", "quoting", "bytes", "rows"],
)
def test_refused_files(content: bytes, status_code: int, code: str) -> None:
    with pytest.raises(ApiError) as error:
        read_rows(content, trades_csv.COLUMNS)

    assert (error.value.status_code, error.value.code) == (status_code, code)


def test_the_row_limit_itself_is_allowed() -> None:
    content = f"{HEADER}\n{(LINE + chr(10)) * MAX_ROWS}".encode()

    assert len(read_rows(content, trades_csv.COLUMNS)) == MAX_ROWS
