"""The values a trade shows: calculated ones, with your overrides over them."""

from typing import Any

import pytest

from tests.helpers import client
from tests.trade_helpers import add_trade, get

SHORT: dict[str, Any] = {"direction": "short", "close_price": "90"}
OPEN: dict[str, Any] = {"status": "open"}


@pytest.mark.parametrize(
    ("trade", "journal", "expected"),
    [
        pytest.param(
            {},
            None,
            {
                "net_pnl": "20",
                "pnl_pct": "10",
                "stop_loss": None,
                "initial_risk": None,
                "r_multiple": None,
                "expected_rr": None,
                "outcome": "win",
                "duration_seconds": 3600,
                "return_on_margin_pct": None,
                "return_on_equity_pct": None,
            },
            id="no-levels",
        ),
        pytest.param(
            {"estimated_stop_loss": "95"},
            None,
            {"stop_loss": "95", "initial_risk": "10", "r_multiple": "2"},
            id="estimated-stop",
        ),
        pytest.param(
            {"estimated_stop_loss": "95", "exchange_stop_loss": "90"},
            None,
            {"stop_loss": "90", "initial_risk": "20", "r_multiple": "1"},
            id="exchange-beats-estimate",
        ),
        pytest.param(
            {"estimated_stop_loss": "95", "exchange_stop_loss": "90"},
            {"stop_loss": "80"},
            {"stop_loss": "80", "initial_risk": "40", "r_multiple": "0.5"},
            id="manual-beats-exchange",
        ),
        pytest.param(
            {},
            {"stop_loss": "105"},
            {"stop_loss": "105", "initial_risk": None, "r_multiple": None},
            id="long-stop-above-entry",
        ),
        pytest.param(
            {},
            {"stop_loss": "100"},
            {"initial_risk": None, "r_multiple": None},
            id="stop-at-entry",
        ),
        pytest.param(
            SHORT,
            {"stop_loss": "105", "take_profit": "85"},
            {"initial_risk": "10", "r_multiple": "2", "expected_rr": "3"},
            id="short",
        ),
        pytest.param(
            SHORT,
            {"stop_loss": "95"},
            {"initial_risk": None},
            id="short-stop-below-entry",
        ),
        pytest.param(
            {},
            {"stop_loss": "90", "take_profit": "130"},
            {"expected_rr": "3", "take_profit_from_rr": None},
            id="expected-rr",
        ),
        pytest.param(
            {},
            {"stop_loss": "90", "take_profit": "95"},
            {"expected_rr": None},
            id="target-on-the-loss-side",
        ),
        pytest.param(
            {},
            {"stop_loss": "90", "expected_rr": "2"},
            {"expected_rr": "2", "take_profit": None, "take_profit_from_rr": "120"},
            id="target-from-rr",
        ),
        pytest.param(
            SHORT,
            {"stop_loss": "110", "expected_rr": "2"},
            {"take_profit_from_rr": "80"},
            id="short-target-from-rr",
        ),
        pytest.param(
            SHORT,
            {"stop_loss": "110", "expected_rr": "20"},
            {"take_profit_from_rr": None},
            id="target-below-zero",
        ),
        pytest.param(
            {"net_pnl": "1", "estimated_stop_loss": "95"},
            None,
            {"r_multiple": "0.1", "outcome": "breakeven"},
            id="breakeven-at-plus-0.1r",
        ),
        pytest.param(
            {"net_pnl": "-1", "estimated_stop_loss": "95"},
            None,
            {"r_multiple": "-0.1", "outcome": "breakeven"},
            id="breakeven-at-minus-0.1r",
        ),
        pytest.param(
            {"net_pnl": "1.01", "estimated_stop_loss": "95"},
            None,
            {"outcome": "win"},
            id="just-above-the-band",
        ),
        pytest.param({"net_pnl": "0"}, None, {"outcome": "breakeven"}, id="zero-without-r"),
        pytest.param({"net_pnl": "-0.01"}, None, {"outcome": "loss"}, id="loss-without-r"),
        pytest.param(
            {}, {"force_breakeven": True}, {"outcome": "breakeven"}, id="forced-breakeven"
        ),
        pytest.param(
            {"estimated_stop_loss": "95"},
            {"net_pnl": "-10"},
            {"net_pnl": "-10", "pnl_pct": "-5", "r_multiple": "-1", "outcome": "loss"},
            id="net-override-carries-through",
        ),
        pytest.param(
            {},
            {"net_pnl": "0", "r_multiple": "3"},
            {"r_multiple": "3", "outcome": "breakeven"},
            id="r-override",
        ),
        pytest.param(
            {"margin_used": "40", "equity_at_open": "1000"},
            None,
            {"return_on_margin_pct": "50", "return_on_equity_pct": "2"},
            id="returns",
        ),
        pytest.param(
            {"margin_used": "40"},
            {"pnl_pct": "1", "return_on_margin_pct": "2", "return_on_equity_pct": "3"},
            {"pnl_pct": "1", "return_on_margin_pct": "2", "return_on_equity_pct": "3"},
            id="percentage-overrides",
        ),
        pytest.param(
            {"net_pnl": "1", "open_value": "3"},
            None,
            {"pnl_pct": "33.333333333333333333"},
            id="eighteen-places",
        ),
        pytest.param({"open_value": "0"}, None, {"pnl_pct": None}, id="nothing-to-divide-by"),
        pytest.param(
            OPEN,
            # A rebuild can reopen a trade whose results were overridden.
            {"stop_loss": "90", "take_profit": "130", "net_pnl": "5", "r_multiple": "1"},
            {
                "net_pnl": None,
                "pnl_pct": None,
                "r_multiple": None,
                "outcome": None,
                "duration_seconds": None,
                "initial_risk": "20",
                "expected_rr": "3",
            },
            id="open-trade",
        ),
    ],
)
def test_values(
    trade: dict[str, Any],
    journal: dict[str, Any] | None,
    expected: dict[str, Any],
    database_url: str,
) -> None:
    api = client(database_url)
    trade_id = add_trade(database_url, journal=journal, **trade)

    body = get(api, f"trades/{trade_id}")

    assert {name: body[name] for name in expected} == expected


@pytest.mark.parametrize(
    ("trade", "journal", "sources"),
    [
        (
            {},
            None,
            {"net_pnl": "computed", "pnl_pct": "computed", "stop_loss": None, "r_multiple": None},
        ),
        (
            {"estimated_stop_loss": "95", "estimated_take_profit": "130"},
            None,
            {"stop_loss": "estimated", "take_profit": "estimated", "expected_rr": "computed"},
        ),
        ({"exchange_stop_loss": "95"}, None, {"stop_loss": "exchange", "r_multiple": "computed"}),
        (
            {"estimated_stop_loss": "95"},
            {"stop_loss": "90", "net_pnl": "1", "r_multiple": "1", "expected_rr": "1"},
            {
                "stop_loss": "manual",
                "net_pnl": "manual",
                "r_multiple": "manual",
                "expected_rr": "manual",
                "pnl_pct": "computed",
            },
        ),
        (OPEN, {"net_pnl": "1"}, {"net_pnl": None, "pnl_pct": None}),
    ],
)
def test_value_sources(
    trade: dict[str, Any],
    journal: dict[str, Any] | None,
    sources: dict[str, str | None],
    database_url: str,
) -> None:
    api = client(database_url)
    trade_id = add_trade(database_url, journal=journal, **trade)

    body = get(api, f"trades/{trade_id}")

    assert {name: body["sources"][name] for name in sources} == sources
