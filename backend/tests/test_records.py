from typing import Any
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import delete

from app.db.models import TradeFill
from tests.helpers import BEARER, client
from tests.test_imports import connect, counts, database, send
from tests.test_rebuild import add_events, at, run_rebuild, trades, wire

FILLS = "/api/v1/fills"
EVENTS = "/api/v1/cash-events"
INSTRUMENTS = "/api/v1/instruments"


def get(api: TestClient, path: str, **params: Any) -> dict[str, Any]:
    response = api.get(path, params=params, headers=BEARER)
    assert response.status_code == 200, response.text
    body: dict[str, Any] = response.json()
    return body


def two_connections(database_url: str) -> tuple[TestClient, str, str]:
    """Main has BTC fills at minutes 0 and 10 and an ETH one at 20; Other has a BTC one at 30."""
    api = client(database_url)
    main, other = connect(api, "Main"), connect(api, "Other")
    counts(send(api, main, [wire(0, "buy"), wire(10, "sell"), wire(20, "buy", asset="ETH")]))
    counts(send(api, other, [wire(30, "buy")]))
    return api, main.rsplit("/", 1)[1], other.rsplit("/", 1)[1]


def ids(body: dict[str, Any]) -> list[str]:
    return [item["external_id"] for item in body["items"]]


def instrument_id(api: TestClient, asset: str) -> str:
    [match] = [i for i in get(api, INSTRUMENTS)["items"] if i["base_asset"] == asset]
    return str(match["id"])


def test_a_fill_is_returned_with_its_instrument(database_url: str) -> None:
    api = client(database_url)
    path = connect(api)
    sent = wire(0, "buy", "0.000000000000000001", "50000.500", fee="0.00")
    run = send(api, path, [sent]).json()["run_id"]

    body = get(api, FILLS)

    [item] = body["items"]
    assert body == {"items": [item], "total": 1, "page": 1, "page_size": 100}
    assert item == {
        "id": item["id"],
        "connection_id": path.rsplit("/", 1)[1],
        "instrument": {
            "id": instrument_id(api, "BTC"),
            "exchange": "variational",
            "native_key": "perpetual_future:BTC",
            "contract_type": "perpetual_future",
            "base_asset": "BTC",
            "settle_asset": "USD",
            "price_decimals": None,
        },
        "external_id": "BTC-0",
        "external_order_id": None,
        "side": "buy",
        "kind": "trade",
        "quantity": "0.000000000000000001",
        "price": "50000.5",
        "fee": "0",
        "fee_asset": None,
        "liquidity": None,
        "executed_at": "2026-01-05T14:00:00Z",
        "sequence": None,
        "reported_realized_pnl": None,
        "reported_position_before": None,
        "liquidation_trigger_price": None,
        "source": "csv",
        "sync_run_id": run,
        "created_at": item["created_at"],
        "updated_at": item["updated_at"],
    }


@pytest.mark.parametrize(
    ("params", "expected"),
    [
        ({}, ["BTC-30", "ETH-20", "BTC-10", "BTC-0"]),
        ({"connection_id": "main"}, ["ETH-20", "BTC-10", "BTC-0"]),
        ({"connection_id": "other"}, ["BTC-30"]),
        ({"instrument_id": "ETH"}, ["ETH-20"]),
        ({"connection_id": "main", "instrument_id": "BTC"}, ["BTC-10", "BTC-0"]),
        # The start is included and the end is not.
        ({"from": at(10).isoformat()}, ["BTC-30", "ETH-20", "BTC-10"]),
        ({"to": at(10).isoformat()}, ["BTC-0"]),
        ({"from": "2026-01-05T09:10:00-05:00", "to": at(30).isoformat()}, ["ETH-20", "BTC-10"]),
        ({"unmatched": "false"}, ["BTC-30", "ETH-20", "BTC-10", "BTC-0"]),
        ({"unmatched": "true"}, []),
        ({"connection_id": str(uuid4())}, []),
    ],
)
def test_fill_filters(params: dict[str, str], expected: list[str], database_url: str) -> None:
    api, main, other = two_connections(database_url)
    names = {"main": main, "other": other}
    if "connection_id" in params:
        params = {**params, "connection_id": names.get(params["connection_id"], str(uuid4()))}
    if "instrument_id" in params:
        params = {**params, "instrument_id": instrument_id(api, params["instrument_id"])}

    body = get(api, FILLS, **params)

    assert ids(body) == expected
    assert body["total"] == len(expected)


def test_unmatched_fills(database_url: str) -> None:
    api, _, _ = two_connections(database_url)
    with database(database_url) as db, db.begin():
        db.execute(delete(TradeFill))

    assert get(api, FILLS, unmatched="true")["total"] == 4


@pytest.mark.parametrize(
    ("page", "expected"),
    [(1, ["BTC-30", "ETH-20", "BTC-10"]), (2, ["BTC-0"]), (3, [])],
)
def test_fill_pages(page: int, expected: list[str], database_url: str) -> None:
    api, _, _ = two_connections(database_url)

    body = get(api, FILLS, page=page, page_size=3)

    assert ids(body) == expected
    assert (body["total"], body["page"], body["page_size"]) == (4, page, 3)


def test_records_of_a_deleted_connection_are_kept(database_url: str) -> None:
    api, main, _ = two_connections(database_url)

    api.delete(f"/api/v1/connections/{main}", headers=BEARER)

    assert get(api, FILLS)["total"] == 4


def with_events(database_url: str) -> TestClient:
    """One closed trade from minute 0 to 10, with events inside, after and without a market."""
    api = client(database_url)
    path = connect(api)
    counts(send(api, path, [wire(0, "buy"), wire(10, "sell")]))
    add_events(
        database_url,
        ("fee", "-0.50", 0),
        ("funding", "-2", 5),
        ("funding", "1", 40),
        ("realized_pnl", "3", None),
    )
    run_rebuild(database_url)
    return api


@pytest.mark.parametrize(
    ("params", "expected"),
    [
        ({}, ["event-2", "event-1", "event-0", "event-3"]),
        ({"kind": "funding"}, ["event-2", "event-1"]),
        ({"kind": "fee"}, ["event-0"]),
        ({"trade_id": "the trade"}, ["event-1", "event-0"]),
        ({"unassigned": "true"}, ["event-2", "event-3"]),
        ({"from": at(5).isoformat()}, ["event-2", "event-1"]),
        ({"to": at(5).isoformat()}, ["event-0", "event-3"]),
        ({"instrument_id": "BTC"}, ["event-2", "event-1", "event-0"]),
        ({"connection_id": str(uuid4())}, []),
    ],
)
def test_cash_event_filters(params: dict[str, str], expected: list[str], database_url: str) -> None:
    api = with_events(database_url)
    if "trade_id" in params:
        params = {"trade_id": str(trades(database_url)[0].id)}
    if "instrument_id" in params:
        params = {"instrument_id": instrument_id(api, "BTC")}

    body = get(api, EVENTS, **params)

    # Two events share minute 0, so their order there is not fixed.
    assert sorted(ids(body)) == sorted(expected)
    assert body["total"] == len(expected)


def test_a_cash_event(database_url: str) -> None:
    api = with_events(database_url)

    items = {item["external_id"]: item for item in get(api, EVENTS)["items"]}

    fee = items["event-0"]
    assert (fee["kind"], fee["amount"], fee["asset"]) == ("fee", "-0.5", "USD")
    assert fee["trade_id"] == str(trades(database_url)[0].id)
    assert fee["instrument"]["native_key"] == "perpetual_future:BTC"
    assert fee["occurred_at"] == "2026-01-05T14:00:00Z"
    assert items["event-3"]["instrument"] is None
    assert get(api, EVENTS, page_size=1, page=4)["total"] == 4


def test_instruments(database_url: str) -> None:
    api, _, _ = two_connections(database_url)

    items = get(api, INSTRUMENTS)["items"]

    assert [item["native_key"] for item in items] == [
        "perpetual_future:BTC",
        "perpetual_future:ETH",
    ]


@pytest.mark.parametrize("path", [FILLS, EVENTS])
@pytest.mark.parametrize(
    ("params", "field"),
    [
        ({"from": "2026-01-05T14:00:00"}, "from"),
        ({"to": "leak-canary"}, "to"),
        ({"connection_id": "leak-canary"}, "connection_id"),
        ({"page": "0"}, "page"),
        ({"page": "99999999999999999999"}, "page"),
        ({"page_size": "501"}, "page_size"),
        ({"page_size": "0"}, "page_size"),
    ],
)
def test_refused_filters(path: str, params: dict[str, str], field: str) -> None:
    response = client().get(path, params=params, headers=BEARER)

    assert response.status_code == 422, response.text
    assert list(response.json()["error"]["fields"]) == [field]
    assert "leak-canary" not in response.text


@pytest.mark.parametrize("path", [FILLS, EVENTS, INSTRUMENTS])
@pytest.mark.parametrize(("headers", "status_code"), [(BEARER, 503), ({}, 401)])
def test_without_a_database(path: str, headers: dict[str, str], status_code: int) -> None:
    assert client().get(path, headers=headers).status_code == status_code
