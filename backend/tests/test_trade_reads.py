"""The trade list, its totals, one trade, the calendar and the export."""

import csv
import io
import time
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from typing import Any, get_args
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import insert, select

from app.api.calendar import day_outcome
from app.api.export import COLUMNS, safe_text
from app.api.trades import SortField
from app.db.models import Trade
from tests.helpers import BEARER, client
from tests.test_imports import connect, counts, database, fills_in, send
from tests.trade_helpers import START, add_trade, delete_connection, get


def utc(*parts: int) -> datetime:
    return datetime(*parts, tzinfo=UTC)  # type: ignore[arg-type, misc]


def seeded(database_url: str) -> tuple[TestClient, dict[str, str]]:
    """Four trades that differ in every way the list filters on, by name."""
    api = client(database_url)
    ids = {
        "win": add_trade(
            database_url,
            estimated_take_profit="110",
            journal={"strategy": "Breakout", "stop_loss": "90"},
        ),
        "loss": add_trade(
            database_url,
            asset="ETH",
            direction="short",
            opened_at=START + timedelta(days=1),
            net_pnl="-10",
            gross_pnl="-10",
            estimated_stop_loss="105",
        ),
        "flat": add_trade(
            database_url,
            nickname="Old",
            opened_at=START + timedelta(days=40),
            net_pnl="0",
            journal={"strategy": "breakout", "notes_md": "Held\n\n![a](/api/v1/images/x) fine"},
        ),
        "open": add_trade(
            database_url, status="open", opened_at=START + timedelta(days=41), max_size="5"
        ),
    }
    delete_connection(database_url, "Old")
    return api, {name: str(trade_id) for name, trade_id in ids.items()}


def listed(api: TestClient, ids: dict[str, str], **params: Any) -> list[str]:
    names = {trade_id: name for name, trade_id in ids.items()}
    return [names[item["id"]] for item in get(api, "trades", **params)["items"]]


def test_newest_closed_first_with_open_trades_last(database_url: str) -> None:
    api, ids = seeded(database_url)

    assert listed(api, ids) == ["flat", "loss", "win", "open"]


@pytest.mark.parametrize(
    ("params", "expected"),
    [
        ({"status": "closed"}, ["flat", "loss", "win"]),
        ({"status": "open"}, ["open"]),
        ({"direction": "short"}, ["loss"]),
        ({"outcome": "win"}, ["win"]),
        ({"outcome": "loss"}, ["loss"]),
        ({"outcome": "breakeven"}, ["flat"]),
        ({"outcome": "win", "status": "open"}, []),
        ({"strategy": "BREAKOUT"}, ["flat", "win"]),
        ({"strategy": "Break"}, []),
        ({"from_date": "2026-01-06"}, ["flat", "loss"]),
        ({"to_date": "2026-01-06"}, ["loss", "win"]),
        ({"from_date": "2026-01-06", "to_date": "2026-01-06"}, ["loss"]),
        ({"date_field": "opened", "from_date": "2026-02-15"}, ["open"]),
        ({"to_date": "9999-12-31"}, ["flat", "loss", "win"]),
    ],
)
def test_filters(params: dict[str, str], expected: list[str], database_url: str) -> None:
    api, ids = seeded(database_url)

    assert listed(api, ids, **params) == expected


@pytest.mark.parametrize(("name", "expected"), [("connection", ["flat"]), ("instrument", ["loss"])])
def test_filters_by_id(name: str, expected: list[str], database_url: str) -> None:
    api, ids = seeded(database_url)
    wanted = get(api, f"trades/{ids[expected[0]]}")[name]["id"]

    assert listed(api, ids, **{f"{name}_id": wanted}) == expected


# US clocks went forward on 8 March 2026 and back on 1 November.
@pytest.mark.parametrize(
    ("day", "closed_at", "included"),
    [
        ("2026-03-08", utc(2026, 3, 8, 4, 59, 59), False),
        ("2026-03-08", utc(2026, 3, 8, 5, 0), True),
        ("2026-03-08", utc(2026, 3, 9, 3, 59, 59), True),
        ("2026-03-08", utc(2026, 3, 9, 4, 0), False),
        ("2026-11-01", utc(2026, 11, 1, 3, 59, 59), False),
        ("2026-11-01", utc(2026, 11, 1, 4, 0), True),
        ("2026-11-01", utc(2026, 11, 2, 4, 59, 59), True),
        ("2026-11-01", utc(2026, 11, 2, 5, 0), False),
    ],
)
def test_days_are_eastern(day: str, closed_at: datetime, included: bool, database_url: str) -> None:
    api = client(database_url)
    add_trade(database_url, opened_at=closed_at - timedelta(minutes=1), closed_at=closed_at)

    assert get(api, "trades", from_date=day, to_date=day)["total"] == int(included)
    month = get(api, "calendar", months=day[:7])["months"][0]
    assert (day in [entry["date"] for entry in month["days"]]) is included


@pytest.mark.parametrize("order", ["asc", "desc"])
@pytest.mark.parametrize("field", get_args(SortField))
def test_sorting_puts_blanks_last(field: str, order: str, database_url: str) -> None:
    api, _ = seeded(database_url)

    items = get(api, "trades", sort=field, order=order)["items"]

    values = [item[field] for item in items]
    present = [value for value in values if value is not None]
    assert values == present + [None] * (len(values) - len(present))
    keys = [value if field.endswith("_at") else Decimal(value) for value in present]
    assert keys == sorted(keys, reverse=order == "desc")


def test_paging(database_url: str) -> None:
    api, ids = seeded(database_url)

    body = get(api, "trades", page=2, page_size=3)

    assert (body["total"], body["page"], body["page_size"]) == (4, 2, 3)
    assert [item["id"] for item in body["items"]] == [ids["open"]]


@pytest.mark.parametrize(
    "params",
    [
        {"sort": "notes_md"},
        {"order": "up"},
        {"status": "any"},
        {"outcome": "draw"},
        {"page_size": 501},
        {"from_date": "yesterday"},
        {"strategy": "a\x00b"},
    ],
)
def test_refused_list_parameters(params: dict[str, Any], database_url: str) -> None:
    response = client(database_url).get("/api/v1/trades", params=params, headers=BEARER)

    assert response.status_code == 422


def test_a_row_shows_the_journal_and_a_kept_connection(database_url: str) -> None:
    api, ids = seeded(database_url)

    row = get(api, "trades", page_size=1)["items"][0]

    assert row["id"] == ids["flat"]
    assert row["connection"]["nickname"] == "Old"
    assert row["connection"]["deleted"] is True
    assert row["strategy"] == "breakout"
    assert row["notes_preview"] == "Held fine"


@pytest.mark.parametrize(
    ("params", "expected"),
    [
        (
            {},
            {
                "count": 3,
                "net_pnl": "10",
                "wins": 1,
                "losses": 1,
                "breakevens": 1,
                "win_rate_pct": "50",
                # +1R on the win, -1R on the loss, and the third has no stop.
                "total_r": "0",
                "missing_r": 1,
            },
        ),
        (
            {"strategy": "breakout", "to_date": "2026-01-05"},
            {"count": 1, "net_pnl": "20", "win_rate_pct": "100", "total_r": "1"},
        ),
        (
            {"from_date": "2026-02-01"},
            {"count": 1, "net_pnl": "0", "breakevens": 1, "win_rate_pct": None, "total_r": None},
        ),
        (
            {"outcome": "loss"},
            {"count": 1, "net_pnl": "-10", "wins": 0, "losses": 1, "win_rate_pct": "0"},
        ),
        (
            {"from_date": "2027-01-01"},
            {"count": 0, "net_pnl": None, "win_rate_pct": None, "total_r": None, "missing_r": 0},
        ),
    ],
)
def test_summary(params: dict[str, str], expected: dict[str, Any], database_url: str) -> None:
    api, _ = seeded(database_url)

    body = get(api, "trades/summary", **params)

    assert {name: body[name] for name in expected} == expected


def test_details_include_the_fills_and_precision(database_url: str) -> None:
    api = client(database_url)
    path = connect(api)
    counts(send(api, path, fills_in(api, path)))
    first = get(api, "trades", sort="opened_at", order="asc")["items"][0]

    body = get(api, f"trades/{first['id']}")

    assert body["journal"]["version"] == 0
    assert body["journal"]["updated_at"] is None
    assert body["cash_events"] == [] and body["images"] == []
    assert [fill["role"] for fill in body["fills"]][0] == "open"
    assert all(fill["quantity"] == fill["fill_quantity"] for fill in body["fills"])
    places = max(len(fill["price"].partition(".")[2]) for fill in body["fills"])
    assert body["price_decimals"] == places
    assert first["price_decimals"] == places


def test_an_unknown_trade(database_url: str) -> None:
    response = client(database_url).get(f"/api/v1/trades/{uuid4()}", headers=BEARER)

    assert response.status_code == 404
    assert response.json()["error"]["code"] == "trade_not_found"


def test_calendar(database_url: str) -> None:
    api, _ = seeded(database_url)

    body = get(api, "calendar", months=["2026-02", "2026-01", "2026-03", "2026-01"])

    january, february, march = body["months"]
    assert [january["month"], february["month"], march["month"]] == [
        "2026-01",
        "2026-02",
        "2026-03",
    ]
    assert [
        (day["date"], day["net_pnl"], day["r"], day["net_pnl_outcome"], day["r_outcome"])
        for day in january["days"]
    ] == [
        ("2026-01-05", "20", "1", "win", "win"),
        ("2026-01-06", "-10", "-1", "loss", "loss"),
    ]
    summary = get(api, "trades/summary", from_date="2026-01-01", to_date="2026-01-31")
    assert january["totals"] == {
        "trades": summary["count"],
        "net_pnl": summary["net_pnl"],
        "r": summary["total_r"],
        "wins": 1,
        "losses": 1,
        "breakevens": 0,
        "missing_r": 0,
    }
    assert february["days"][0]["missing_r"] == 1
    assert february["days"][0]["net_pnl_outcome"] == "breakeven"
    assert february["days"][0]["r_outcome"] is None
    assert february["days"][0]["breakevens"] == 1
    assert march["days"] == [] and march["totals"]["trades"] == 0
    assert march["totals"]["net_pnl"] is None


@pytest.mark.parametrize(
    ("total", "r", "missing_r", "expected"),
    [
        (None, None, 0, None),
        ("0", "5", 0, "breakeven"),
        ("0", None, 1, "breakeven"),
        ("12", "0.1", 0, "breakeven"),
        ("12", "-0.1", 0, "breakeven"),
        ("12", "0.11", 0, "win"),
        ("-12", "-0.11", 0, "loss"),
        ("-12", "0.05", 0, "breakeven"),
        # Trades without R could hide a real result, so the band doesn't apply.
        ("12", "0.05", 1, "win"),
        ("-12", "0.05", 2, "loss"),
        ("-0.5", None, 1, "loss"),
    ],
)
def test_a_days_color(
    total: str | None, r: str | None, missing_r: int, expected: str | None
) -> None:
    amount = None if total is None else Decimal(total)

    assert day_outcome(amount, None if r is None else Decimal(r), missing_r) == expected


def test_a_day_within_the_band_is_break_even_in_dollars_too(database_url: str) -> None:
    api = client(database_url)
    # A $1 win against $20 of risk is 0.05R. A second trade with no stop has no R at all.
    add_trade(database_url, net_pnl="1", gross_pnl="1", journal={"stop_loss": "90"})
    add_trade(
        database_url,
        asset="ETH",
        opened_at=START + timedelta(minutes=5),
        net_pnl="1",
        gross_pnl="1",
    )
    add_trade(
        database_url, opened_at=START + timedelta(days=1), net_pnl="1", journal={"stop_loss": "90"}
    )

    first, second = get(api, "calendar", months="2026-01")["months"][0]["days"]

    assert (first["r_outcome"], first["net_pnl_outcome"], first["missing_r"]) == ("win", "win", 1)
    assert (second["r_outcome"], second["net_pnl_outcome"], second["missing_r"]) == (
        "breakeven",
        "breakeven",
        0,
    )


def test_calendar_takes_the_list_filters(database_url: str) -> None:
    api, _ = seeded(database_url)

    month = get(api, "calendar", months="2026-01", direction="short")["months"][0]

    assert month["totals"]["trades"] == 1
    assert month["totals"]["net_pnl"] == "-10"


@pytest.mark.parametrize(
    "months",
    [[], ["2026-13"], ["2026-1"], ["0000-01"], [f"2026-{month:02}" for month in range(1, 13)] * 2],
)
def test_refused_months(months: list[str], database_url: str) -> None:
    response = client(database_url).get(
        "/api/v1/calendar", params={"months": months}, headers=BEARER
    )

    assert response.status_code == 422


def test_export(database_url: str) -> None:
    api, ids = seeded(database_url)

    response = api.get("/api/v1/export/trades.csv", headers=BEARER)

    assert response.status_code == 200
    assert response.headers["content-type"].startswith("text/csv")
    assert response.headers["content-disposition"] == 'attachment; filename="trades.csv"'
    rows = list(csv.DictReader(io.StringIO(response.text)))
    assert tuple(rows[0]) == COLUMNS
    assert [row["id"] for row in rows] == [ids[name] for name in ("win", "loss", "flat", "open")]
    win, loss, flat, still_open = rows
    assert win["opened_at"] == "2026-01-05T09:00:00-05:00"
    assert (win["stop_loss"], win["stop_loss_source"], win["r_multiple"]) == ("90", "manual", "1")
    assert (loss["net_pnl"], loss["direction"], loss["asset"]) == ("-10", "short", "ETH")
    assert flat["notes_md"] == "Held\n\n![a](/api/v1/images/x) fine"
    assert flat["connection"] == "Old"
    assert (still_open["closed_at"], still_open["net_pnl"]) == ("", "")


def exported(api: TestClient, **params: Any) -> list[dict[str, str]]:
    response = api.get("/api/v1/export/trades.csv", params=params, headers=BEARER)
    assert response.status_code == 200
    return list(csv.DictReader(io.StringIO(response.text)))


@pytest.mark.parametrize(
    ("params", "expected"),
    [
        ({"status": "closed"}, ["win", "loss", "flat"]),
        ({"status": "closed", "direction": "short"}, ["loss"]),
        ({"strategy": "BREAKOUT"}, ["win", "flat"]),
        ({"date_field": "opened", "from_date": "2026-01-06", "to_date": "2026-01-06"}, ["loss"]),
        ({"status": "closed", "sort": "net_pnl", "order": "asc"}, ["loss", "flat", "win"]),
        ({"status": "closed", "sort": "closed_at"}, ["flat", "loss", "win"]),
        ({"sort": "closed_at", "order": "asc"}, ["win", "loss", "flat", "open"]),
        ({"status": "closed", "outcome": "win", "direction": "short"}, []),
    ],
)
def test_export_follows_the_list(
    params: dict[str, str], expected: list[str], database_url: str
) -> None:
    api, ids = seeded(database_url)
    names = {trade_id: name for name, trade_id in ids.items()}

    rows = exported(api, columns=["id"], **params)

    assert [names[row["id"]] for row in rows] == expected


@pytest.mark.parametrize(
    "columns",
    [["asset"], ["net_pnl", "asset", "notes_md"], ["strategy", "closed_at", "contract_type"]],
)
def test_export_has_the_columns_asked_for(columns: list[str], database_url: str) -> None:
    api, _ = seeded(database_url)

    rows = exported(api, columns=columns)

    assert len(rows) == 4
    assert all(list(row) == columns for row in rows)


@pytest.mark.parametrize(
    "params",
    [
        {"columns": "password"},
        {"columns": ["asset"] * (len(COLUMNS) + 1)},
        {"sort": "strategy"},
        {"status": "pending"},
    ],
)
def test_refused_exports(params: dict[str, Any], database_url: str) -> None:
    response = client(database_url).get("/api/v1/export/trades.csv", params=params, headers=BEARER)

    assert response.status_code == 422


@pytest.mark.parametrize(
    ("value", "escaped"),
    [
        ("=1+1", True),
        ("+1", True),
        ("@cmd", True),
        ("-1+1", True),
        ("- a list item", False),
        ("-", False),
        ("plain", False),
        ("", False),
    ],
)
def test_formulas_are_escaped(value: str, escaped: bool) -> None:
    assert safe_text(value) == (f"'{value}" if escaped else value)


def test_five_thousand_trades_load_quickly(database_url: str) -> None:
    api = client(database_url)
    add_trade(database_url, estimated_stop_loss="95")
    with database(database_url) as db, db.begin():
        template = db.scalars(select(Trade)).one()
        copied = {
            column.key: getattr(template, column.key)
            for column in Trade.__table__.columns
            if column.key not in ("id", "recalculated_at")
        }
        db.execute(
            insert(Trade),
            [
                {
                    **copied,
                    "opened_at": START + timedelta(hours=number),
                    "closed_at": START + timedelta(hours=number, minutes=30),
                }
                for number in range(1, 5_000)
            ],
        )

    months = [f"2026-{month:02}" for month in range(1, 13)]
    for path, params in (
        ("trades", {"page_size": 100}),
        ("trades", {"sort": "r_multiple", "page": 50, "page_size": 100}),
        ("trades/summary", {}),
        ("calendar", {"months": months}),
    ):
        started = time.perf_counter()
        get(api, path, **params)
        assert time.perf_counter() - started < 2, path
    assert get(api, "trades/summary")["count"] == 5_000
