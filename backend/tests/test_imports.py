from collections.abc import Iterator
from decimal import Decimal
from pathlib import Path
from typing import Any
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient
from httpx import Response
from sqlalchemy import create_engine, func, select
from sqlalchemy.orm import Session

from app.core.limits import MAX_BODY_BYTES
from app.db.models import Fill, Instrument, SyncRun
from app.db.session import parse_database_url
from app.exchanges.base import Capabilities
from app.exchanges.registry import ADAPTERS
from app.exchanges.variational import VariationalAdapter
from tests.helpers import BEARER, ORIGIN, PASSWORD, client

CONNECTIONS = "/api/v1/connections"
FIXTURE = (Path(__file__).parent / "fixtures" / "variational_trades.csv").read_bytes()
HEADER, *LINES = FIXTURE.decode().splitlines()


def csv_of(*lines: str) -> bytes:
    return "\n".join([HEADER, *lines]).encode()


def connect(api: TestClient, nickname: str = "Main") -> str:
    """The path of a new connection."""
    body = {"exchange": "variational", "nickname": nickname}
    response = api.post(CONNECTIONS, json=body, headers=BEARER)
    assert response.status_code == 201, response.text
    return f"{CONNECTIONS}/{response.json()['id']}"


def parse(api: TestClient, path: str, content: bytes = FIXTURE) -> Response:
    files = {"file": ("export.csv", content, "text/csv")}
    response: Response = api.post(f"{path}/csv/parse", files=files, headers=BEARER)
    return response


def statuses(api: TestClient, path: str, content: bytes = FIXTURE) -> list[str]:
    return [item["status"] for item in parse(api, path, content).json()["items"]]


def fills_in(api: TestClient, path: str, content: bytes = FIXTURE) -> list[dict[str, Any]]:
    return [item["fill"] for item in parse(api, path, content).json()["items"] if item["fill"]]


def send(api: TestClient, path: str, fills: list[dict[str, Any]]) -> Response:
    response: Response = api.post(f"{path}/import", json={"fills": fills}, headers=BEARER)
    return response


def counts(response: Response) -> tuple[int, int, int]:
    assert response.status_code == 200, response.text
    body = response.json()
    return body["added"], body["updated"], body["skipped"]


def database(database_url: str) -> Session:
    return Session(create_engine(parse_database_url(database_url)))


def row_counts(database_url: str) -> tuple[int, int, int]:
    """How many fills, runs and instruments are stored."""
    with database(database_url) as db:
        fills, runs, instruments = (
            db.scalar(select(func.count()).select_from(table)) or 0
            for table in (Fill, SyncRun, Instrument)
        )
    return fills, runs, instruments


def test_parsing_describes_every_row_and_writes_nothing(database_url: str) -> None:
    api = client(database_url)
    path = connect(api)

    response = parse(api, path)

    assert response.status_code == 200
    body = response.json()
    assert [item["line"] for item in body["items"]] == [2, 3, 4, 5, 6, 7]
    assert [item["status"] for item in body["items"]] == ["new"] * 6
    assert body["counts"] == {"new": 6, "duplicate": 0, "changed": 0, "skipped": 0, "invalid": 0}
    # Named once, though two rows have the type.
    assert body["warnings"] == ["Unrecognized instrument_type: perpetual_rwa_future"]
    assert row_counts(database_url) == (0, 0, 0)


def test_importing_twice_adds_nothing(database_url: str) -> None:
    api = client(database_url)
    path = connect(api)
    fills = fills_in(api, path)

    first = send(api, path, fills)
    second = send(api, path, fills)

    assert counts(first) == (6, 0, 0)
    assert counts(second) == (0, 0, 6)
    assert statuses(api, path) == ["duplicate"] * 6
    assert row_counts(database_url) == (6, 2, 2)
    with database(database_url) as db:
        runs = db.scalars(select(SyncRun).order_by(SyncRun.started_at)).all()
        assert [(r.method, r.status, r.added, r.skipped) for r in runs] == [
            ("csv", "succeeded", 6, 0),
            ("csv", "succeeded", 0, 6),
        ]
        assert str(runs[0].id) == first.json()["run_id"]
        assert runs[0].finished_at is not None
        # Skipped fills keep the run that wrote them.
        assert set(db.scalars(select(Fill.sync_run_id))) == {runs[0].id}
        assert set(db.scalars(select(Fill.source))) == {"csv"}


def test_only_the_selected_rows_are_imported(database_url: str) -> None:
    api = client(database_url)
    path = connect(api)
    fills = fills_in(api, path)

    assert counts(send(api, path, [fills[1], fills[4]])) == (2, 0, 0)

    assert statuses(api, path) == ["new", "duplicate", "new", "new", "duplicate", "new"]
    assert counts(send(api, path, fills)) == (4, 0, 2)


def test_overlapping_files(database_url: str) -> None:
    api = client(database_url)
    path = connect(api)
    send(api, path, fills_in(api, path, csv_of(*LINES[:4])))
    later = csv_of(*LINES[2:])

    assert statuses(api, path, later) == ["duplicate", "duplicate", "new", "new"]
    assert counts(send(api, path, fills_in(api, path, later))) == (2, 0, 2)


def test_a_changed_value_updates_that_fill(database_url: str) -> None:
    api = client(database_url)
    path = connect(api)
    send(api, path, fills_in(api, path))
    with database(database_url) as db:
        before = {fill.external_id: (fill.id, fill.updated_at) for fill in db.scalars(select(Fill))}
    changed = FIXTURE.replace(b",50000.000000000000,0.020", b",50000.500000000000,0.020")

    assert statuses(api, path, changed) == [
        "duplicate",
        "changed",
        "duplicate",
        "duplicate",
        "duplicate",
        "duplicate",
    ]
    # Parsing alone changes nothing.
    assert statuses(api, path) == ["duplicate"] * 6
    response = send(api, path, fills_in(api, path, changed))

    assert counts(response) == (0, 1, 5)
    with database(database_url) as db:
        after = {fill.external_id: fill for fill in db.scalars(select(Fill))}
    edited = "00000000-0000-4000-8000-000000000001"
    assert after.keys() == before.keys()
    assert after[edited].id == before[edited][0]
    assert after[edited].price == Decimal("50000.5")
    assert str(after[edited].sync_run_id) == response.json()["run_id"]
    assert after[edited].updated_at > before[edited][1]


@pytest.mark.parametrize(
    "changes",
    [
        {"side": "sell"},
        {"kind": "settlement"},
        {"quantity": "0.5"},
        {"fee": "0"},
        {"liquidation_trigger_price": "1"},
        {"executed_at": "2026-01-05T15:10:00.251Z"},
        {
            "instrument": {
                "native_key": "perpetual_future:ETH",
                "contract_type": "perpetual_future",
                "base_asset": "ETH",
                "settle_asset": "USD",
            }
        },
    ],
)
def test_every_compared_value_counts_as_a_change(
    changes: dict[str, Any], database_url: str
) -> None:
    api = client(database_url)
    path = connect(api)
    fill = fills_in(api, path)[0]
    send(api, path, [fill])

    assert counts(send(api, path, [{**fill, **changes}])) == (0, 1, 0)
    assert counts(send(api, path, [{**fill, **changes}])) == (0, 0, 1)


@pytest.mark.parametrize(
    "same",
    [
        {"quantity": "0.01"},
        {"price": "50100.5"},
        {"executed_at": "2026-01-05T10:10:00.250-05:00"},
    ],
)
def test_the_same_value_written_differently_is_not_a_change(
    same: dict[str, str], database_url: str
) -> None:
    api = client(database_url)
    path = connect(api)
    fill = fills_in(api, path)[0]
    send(api, path, [fill])

    assert counts(send(api, path, [{**fill, **same}])) == (0, 0, 1)


def test_repeats_in_one_file_or_request(database_url: str) -> None:
    api = client(database_url)
    path = connect(api)
    doubled = csv_of(LINES[0], LINES[0])

    assert statuses(api, path, doubled) == ["new", "duplicate"]
    assert counts(send(api, path, fills_in(api, path, doubled))) == (1, 0, 1)


def test_one_id_with_two_values_is_refused(database_url: str) -> None:
    api = client(database_url)
    path = connect(api)
    other = LINES[0].replace(",buy,", ",sell,")
    conflicting = csv_of(LINES[0], LINES[1], other)

    body = parse(api, path, conflicting).json()

    assert [item["status"] for item in body["items"]] == ["invalid", "new", "invalid"]
    assert body["items"][0]["fill"] is None
    assert body["items"][0]["message"].startswith("id: ")

    fill, second = fills_in(api, path, csv_of(LINES[0], LINES[1]))
    response = send(api, path, [fill, second, {**fill, "side": "sell"}])

    assert response.status_code == 422
    assert list(response.json()["error"]["fields"]) == [
        "fills.0.external_id",
        "fills.2.external_id",
    ]
    assert row_counts(database_url) == (0, 0, 0)


def test_rows_that_cannot_be_imported_are_reported(database_url: str) -> None:
    api = client(database_url)
    path = connect(api)
    content = csv_of(
        LINES[0].replace(",confirmed,", ",failed,"),
        LINES[1].replace(",buy,", ",hold,"),
        "short,row",
        LINES[2],
    )

    body = parse(api, path, content).json()

    assert [(item["status"], item["fill"] is None) for item in body["items"]] == [
        ("skipped", True),
        ("invalid", True),
        ("invalid", True),
        ("new", False),
    ]
    assert body["items"][1]["message"].startswith("side: ")
    assert body["counts"] == {"new": 1, "duplicate": 0, "changed": 0, "skipped": 1, "invalid": 2}


def test_each_connection_keeps_its_own_fills(database_url: str) -> None:
    api = client(database_url)
    first, second = connect(api, "First"), connect(api, "Second")
    send(api, first, fills_in(api, first))

    assert statuses(api, second) == ["new"] * 6
    assert counts(send(api, second, fills_in(api, second))) == (6, 0, 0)
    # Instruments belong to the exchange, so they are shared.
    assert row_counts(database_url) == (12, 2, 2)


def test_values_are_stored_exactly(database_url: str) -> None:
    api = client(database_url)
    path = connect(api)
    fill = {
        **fills_in(api, path)[0],
        "price": "99999999999999999999.999999999999999999",
        "quantity": "0.000000000000000001",
        "fee": "-0.000000000000000003",
    }

    send(api, path, [fill])

    with database(database_url) as db:
        stored = db.scalars(select(Fill)).one()
    assert str(stored.price) == fill["price"]
    assert f"{stored.quantity:f}" == fill["quantity"]
    assert f"{stored.fee:f}" == fill["fee"]


@pytest.mark.parametrize(
    ("changes", "field"),
    [
        ({"price": 1.5}, "fills.1.price"),
        ({"quantity": "0"}, "fills.1.quantity"),
        ({"price": "leak-canary"}, "fills.1.price"),
        ({"executed_at": "leak-canary"}, "fills.1.executed_at"),
        ({"executed_at": "2026-01-05T14:30:00"}, "fills.1.executed_at"),
        ({"side": "leak-canary"}, "fills.1.side"),
        ({"external_id": "a\u0000b"}, "fills.1.external_id"),
        ({"connection_id": "leak-canary"}, "fills.1.connection_id"),
    ],
)
def test_one_bad_fill_rejects_the_whole_import(
    changes: dict[str, Any], field: str, database_url: str
) -> None:
    api = client(database_url)
    path = connect(api)
    good, other = fills_in(api, path)[:2]

    response = send(api, path, [good, {**other, **changes}])

    assert response.status_code == 422, response.text
    assert list(response.json()["error"]["fields"]) == [field]
    assert "leak-canary" not in response.text
    assert row_counts(database_url) == (0, 0, 0)


@pytest.mark.parametrize(
    "body", [{"fills": []}, {}, {"fills": [], "method": "auto"}, {"fills": [{}] * 10_001}]
)
def test_refused_import_requests(body: dict[str, Any], database_url: str) -> None:
    api = client(database_url)
    path = connect(api)

    response = api.post(f"{path}/import", json=body, headers=BEARER)

    assert response.status_code == 422
    assert row_counts(database_url) == (0, 0, 0)


@pytest.mark.parametrize(
    ("content", "status_code", "code"),
    [(b"", 422, "invalid_csv"), (b"x" * (5 * 1024 * 1024 + 1), 413, "file_too_large")],
    ids=["empty", "too-large"],
)
def test_refused_uploads(content: bytes, status_code: int, code: str, database_url: str) -> None:
    api = client(database_url)

    response = parse(api, connect(api), content)

    assert response.status_code == status_code
    assert response.json()["error"]["code"] == code


@pytest.mark.parametrize("deleted", [True, False])
def test_missing_and_deleted_connections(deleted: bool, database_url: str) -> None:
    api = client(database_url)
    path = connect(api)
    fills = fills_in(api, path)
    if deleted:
        api.delete(path, headers=BEARER)
    else:
        path = f"{CONNECTIONS}/{uuid4()}"

    responses = [
        parse(api, path),
        send(api, path, fills),
        api.post(f"{path}/sync", headers=BEARER),
    ]

    for response in responses:
        assert response.status_code == 404
        assert response.json()["error"]["code"] == "connection_not_found"
    assert row_counts(database_url) == (0, 0, 0)


@pytest.mark.parametrize(
    ("query", "erased"),
    [("", False), ("?erase_trades=false", False), ("?erase_trades=true", True)],
)
def test_deleting_a_connection(query: str, erased: bool, database_url: str) -> None:
    api = client(database_url)
    path, other = connect(api, "Doomed"), connect(api, "Kept")
    for each in (path, other):
        send(api, each, fills_in(api, each))

    assert api.delete(path + query, headers=BEARER).status_code == 204

    assert row_counts(database_url) == ((6, 1, 2) if erased else (12, 2, 2))
    assert statuses(api, other) == ["duplicate"] * 6


def test_sync_is_not_available_for_a_csv_exchange(database_url: str) -> None:
    api = client(database_url)

    response = api.post(f"{connect(api)}/sync", headers=BEARER)

    assert response.status_code == 409
    assert response.json()["error"]["code"] == "sync_not_supported"


# No real exchange lacks CSV or has an API yet, so a stand-in takes Variational's place.
def test_an_api_only_exchange(database_url: str, monkeypatch: pytest.MonkeyPatch) -> None:
    api = client(database_url)
    path = connect(api)
    fills = fills_in(api, path)
    adapter = VariationalAdapter()
    adapter.capabilities = Capabilities(
        csv=False, api=True, funding=False, orders=False, positions=False
    )
    monkeypatch.setitem(ADAPTERS, "variational", adapter)

    for response in (parse(api, path), send(api, path, fills)):
        assert response.status_code == 409
        assert response.json()["error"]["code"] == "csv_not_supported"
    response = api.post(f"{path}/sync", headers=BEARER)
    assert response.status_code == 501
    assert response.json()["error"]["code"] == "not_implemented"
    assert row_counts(database_url) == (0, 0, 0)


@pytest.mark.parametrize("path", ["/api/v1/sync-runs", f"/api/v1/sync-runs/{uuid4()}"])
def test_the_sync_log_is_a_stub(path: str) -> None:
    response = client().get(path, headers=BEARER)

    assert response.status_code == 501
    assert response.json()["error"]["code"] == "not_implemented"


@pytest.mark.parametrize(
    ("origin", "status_code"), [(ORIGIN, 200), (None, 403), ("https://evil.example", 403)]
)
def test_session_uploads_need_an_allowed_origin(
    origin: str | None, status_code: int, database_url: str
) -> None:
    api = client(database_url)
    path = connect(api)
    fills = fills_in(api, path)
    api.post("/api/v1/auth/login", json={"password": PASSWORD}, headers={"Origin": ORIGIN})
    headers = {"Origin": origin} if origin else {}

    uploaded = api.post(f"{path}/csv/parse", files={"file": ("a.csv", FIXTURE)}, headers=headers)
    imported = api.post(f"{path}/import", json={"fills": fills}, headers=headers)

    assert (uploaded.status_code, imported.status_code) == (status_code, status_code)


def chunks(size: int) -> Iterator[bytes]:
    """A body sent without a Content-Length."""
    for _ in range(size // 65_536):
        yield b"x" * 65_536
    yield b"x" * (size % 65_536)


@pytest.mark.parametrize("chunked", [False, True])
@pytest.mark.parametrize("headers", [BEARER, {}], ids=["signed-in", "anonymous"])
@pytest.mark.parametrize(
    ("endpoint", "content_type"),
    [
        (f"{CONNECTIONS}/{uuid4()}/csv/parse", "multipart/form-data; boundary=x"),
        (f"{CONNECTIONS}/{uuid4()}/import", "application/json"),
        ("/api/v1/auth/login", "application/json"),
    ],
    ids=["upload", "import", "login"],
)
def test_oversized_bodies_are_refused(
    endpoint: str, content_type: str, headers: dict[str, str], chunked: bool
) -> None:
    size = MAX_BODY_BYTES + 1
    content = chunks(size) if chunked else b"x" * size

    response = client().post(
        endpoint, content=content, headers={**headers, "Content-Type": content_type}
    )

    assert response.status_code == 413, response.text
    assert response.json()["error"]["code"] == "request_too_large"
    assert response.headers["cache-control"] == "no-store"
