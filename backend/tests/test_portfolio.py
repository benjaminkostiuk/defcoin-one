"""The portfolio curve: cumulative net PnL of closed trades by ET day (P-1 to P-3)."""

from datetime import UTC, date, datetime, timedelta
from typing import Any

import pytest
from fastapi.testclient import TestClient

from app.api.portfolio import eastern_today, window_start
from tests.helpers import BEARER, client
from tests.test_imports import database
from tests.trade_helpers import add_trade, get

TODAY = date(2026, 1, 20)


def on(today: date, database_url: str) -> TestClient:
    api = client(database_url)
    api.app.dependency_overrides[eastern_today] = lambda: today  # type: ignore[attr-defined]
    return api


def closed(database_url: str, closed_at: datetime, net_pnl: str | None, **columns: Any) -> None:
    add_trade(
        database_url,
        opened_at=closed_at - timedelta(hours=1),
        closed_at=closed_at,
        net_pnl=net_pnl,
        **columns,
    )


@pytest.mark.parametrize(
    ("range_", "today", "expected"),
    [
        ("7d", date(2026, 1, 20), date(2026, 1, 14)),
        ("30d", date(2026, 1, 20), date(2025, 12, 22)),
        ("ytd", date(2026, 12, 23), date(2026, 1, 1)),
        ("ytd", date(2026, 1, 1), date(2026, 1, 1)),
        ("6m", date(2026, 12, 23), date(2026, 6, 24)),
        ("6m", date(2026, 3, 31), date(2025, 10, 1)),
        ("1y", date(2026, 12, 23), date(2025, 12, 24)),
        # No Feb 29 a year earlier.
        ("1y", date(2028, 2, 29), date(2027, 3, 1)),
        ("5y", date(2026, 12, 23), date(2021, 12, 24)),
        ("5y", date(2028, 2, 29), date(2023, 3, 1)),
    ],
)
def test_a_window_ends_today_and_counts_today(range_: Any, today: date, expected: date) -> None:
    assert window_start(range_, today) == expected


def test_the_line_starts_from_the_total_before_the_window(database_url: str) -> None:
    api = on(TODAY, database_url)
    closed(database_url, datetime(2025, 12, 1, 15, tzinfo=UTC), "100")
    closed(database_url, datetime(2026, 1, 15, 15, tzinfo=UTC), "20.5", asset="ETH")
    closed(database_url, datetime(2026, 1, 15, 16, tzinfo=UTC), "-5.25")
    closed(database_url, datetime(2026, 1, 18, 15, tzinfo=UTC), "-30")

    body = get(api, "portfolio/pnl", range="7d")

    assert (body["range"], body["from_date"], body["to_date"]) == ("7d", "2026-01-14", "2026-01-20")
    assert (body["starting_pnl"], body["ending_pnl"], body["trades"]) == ("100", "85.25", 3)
    assert body["change_pnl"] == "-14.75"
    assert [(p["date"], p["net_pnl"], p["cumulative_pnl"]) for p in body["points"]] == [
        ("2026-01-14", "0", "100"),
        ("2026-01-15", "15.25", "115.25"),
        ("2026-01-16", "0", "115.25"),
        ("2026-01-17", "0", "115.25"),
        ("2026-01-18", "-30", "85.25"),
        ("2026-01-19", "0", "85.25"),
        ("2026-01-20", "0", "85.25"),
    ]


def test_no_trades_is_a_flat_line_at_zero(database_url: str) -> None:
    api = on(TODAY, database_url)

    body = get(api, "portfolio/pnl")

    assert (body["range"], body["trades"], body["starting_pnl"], body["ending_pnl"]) == (
        "30d",
        0,
        "0",
        "0",
    )
    assert body["change_pnl"] == "0"
    assert len(body["points"]) == 30
    assert {p["cumulative_pnl"] for p in body["points"]} == {"0"}


def test_only_closed_trades_with_a_net_pnl_count(database_url: str) -> None:
    api = on(TODAY, database_url)
    closed(database_url, datetime(2026, 1, 19, 15, tzinfo=UTC), "10")
    closed(database_url, datetime(2026, 1, 19, 16, tzinfo=UTC), None, asset="ETH")
    add_trade(database_url, status="open", opened_at=datetime(2026, 1, 19, 12, tzinfo=UTC))

    body = get(api, "portfolio/pnl", range="7d")

    assert (body["trades"], body["ending_pnl"]) == (1, "10")


@pytest.mark.parametrize(
    ("closed_at", "day"),
    [
        # 23:30 ET on Jan 5 (UTC-5), already Jan 6 in UTC.
        (datetime(2026, 1, 6, 4, 30, tzinfo=UTC), "2026-01-05"),
        (datetime(2026, 1, 6, 5, 0, tzinfo=UTC), "2026-01-06"),
        # After the clocks change on Mar 8, midnight ET is 04:00 UTC.
        (datetime(2026, 3, 9, 3, 59, tzinfo=UTC), "2026-03-08"),
        (datetime(2026, 3, 9, 4, 0, tzinfo=UTC), "2026-03-09"),
    ],
)
def test_days_are_eastern_days_across_daylight_saving(
    closed_at: datetime, day: str, database_url: str
) -> None:
    api = on(date(2026, 3, 31), database_url)
    closed(database_url, closed_at, "7")

    body = get(api, "portfolio/pnl", range="ytd")

    assert [p["date"] for p in body["points"] if p["net_pnl"] != "0"] == [day]
    assert len(body["points"]) == 90


def test_a_trade_closing_on_the_first_day_of_the_window_is_inside_it(database_url: str) -> None:
    api = on(TODAY, database_url)
    # The window starts Jan 14 at midnight ET, which is 05:00 UTC.
    closed(database_url, datetime(2026, 1, 14, 5, 0, tzinfo=UTC), "3")
    closed(database_url, datetime(2026, 1, 14, 4, 59, tzinfo=UTC), "1", asset="ETH")

    body = get(api, "portfolio/pnl", range="7d")

    assert (body["starting_pnl"], body["points"][0]["net_pnl"]) == ("1", "3")


def test_the_filters_of_the_trade_list_apply(database_url: str) -> None:
    api = on(TODAY, database_url)
    closed(database_url, datetime(2026, 1, 19, 15, tzinfo=UTC), "10")
    closed(database_url, datetime(2026, 1, 19, 16, tzinfo=UTC), "-4", direction="short")

    body = get(api, "portfolio/pnl", range="7d", direction="short")

    assert body["ending_pnl"] == "-4"


@pytest.mark.parametrize("range_", ["", "90d", "all", "7D"])
def test_an_unknown_range_is_rejected(range_: str, database_url: str) -> None:
    api = on(TODAY, database_url)

    response = api.get("/api/v1/portfolio/pnl", params={"range": range_}, headers=BEARER)

    assert response.status_code == 422


def test_it_needs_a_session(database_url: str) -> None:
    with database(database_url):
        response = client(database_url).get("/api/v1/portfolio/pnl")

    assert response.status_code == 401
