import json
import logging
from collections.abc import Callable
from typing import Any

import httpx
import pytest
from fastapi.testclient import TestClient
from pydantic import ValidationError

from app.exchanges.base import ConfigChecker
from app.exchanges.hyperliquid import HyperliquidAdapter, HyperliquidConfig
from app.exchanges.registry import ADAPTERS
from tests.helpers import BEARER, client
from tests.test_connections import CONNECTIONS, EXCHANGES, create, exchange_item

CHECK = f"{CONNECTIONS}/test"
ADDRESS = "0xAbCdEf0123456789aBcDeF0123456789abcdef01"
OTHER_ADDRESS = "0x1111111111111111111111111111111111111111"
# What a private key looks like, so what must never be saved or echoed.
PRIVATE_KEY = "0x" + "ab12" * 16
Answer = Callable[[httpx.Request], httpx.Response]


def role(name: str) -> Answer:
    return lambda request: httpx.Response(200, json={"role": name})


class Exchange:
    """Stands in for Hyperliquid, and remembers what it was asked."""

    def __init__(self, answer: Answer) -> None:
        self.requests: list[httpx.Request] = []
        self.answer = answer

    def handle(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        return self.answer(request)


USER = role("user")


def connect(monkeypatch: pytest.MonkeyPatch, answer: Answer = USER) -> Exchange:
    exchange = Exchange(answer)
    adapter = HyperliquidAdapter(transport=httpx.MockTransport(exchange.handle))
    monkeypatch.setitem(ADAPTERS, "hyperliquid", adapter)
    return exchange


def refuse_to_connect(request: httpx.Request) -> httpx.Response:
    raise httpx.ConnectError(f"cannot reach {request.url} for {ADDRESS}")


def check(api: TestClient, address: object = ADDRESS) -> Any:
    return api.post(
        CHECK, json={"exchange": "hyperliquid", "config": {"address": address}}, headers=BEARER
    )


def make(api: TestClient, address: object = ADDRESS, nickname: str = "Main") -> Any:
    return create(api, nickname, exchange="hyperliquid", config={"address": address})


@pytest.mark.parametrize(
    ("value", "stored"),
    [
        (ADDRESS, ADDRESS.lower()),
        (f"  {ADDRESS}\n", ADDRESS.lower()),
        (ADDRESS.upper().replace("0X", "0x"), ADDRESS.lower()),
    ],
)
def test_the_address_is_trimmed_and_lowercased(value: str, stored: str) -> None:
    assert HyperliquidConfig(address=value).address == stored


@pytest.mark.parametrize(
    ("value", "message"),
    [
        (ADDRESS[:-1], "0x followed by 40 hex characters"),
        (ADDRESS + "0", "0x followed by 40 hex characters"),
        (ADDRESS[2:], "0x followed by 40 hex characters"),
        ("0x" + "g" * 40, "0x followed by 40 hex characters"),
        (f"{ADDRESS[:20]} {ADDRESS[20:]}", "0x followed by 40 hex characters"),
        ("", "0x followed by 40 hex characters"),
        (None, "Enter the 0x wallet address"),
        (12, "Enter the 0x wallet address"),
        (PRIVATE_KEY, "looks like a private key"),
        (PRIVATE_KEY[2:], "looks like a private key"),
        (f" {PRIVATE_KEY} ", "looks like a private key"),
    ],
)
def test_a_bad_address_is_refused_without_quoting_it(value: object, message: str) -> None:
    with pytest.raises(ValidationError) as caught:
        HyperliquidConfig(address=value)  # type: ignore[arg-type]

    [problem] = caught.value.errors()
    assert message in problem["msg"]
    assert str(value) not in problem["msg"] or value in (None, "")
    assert PRIVATE_KEY[2:] not in str(caught.value.errors(include_input=False))


def test_nothing_else_may_be_stored() -> None:
    with pytest.raises(ValidationError):
        HyperliquidConfig(address=ADDRESS, private_key=PRIVATE_KEY)  # type: ignore[call-arg]


def test_hyperliquid_is_listed_with_its_address_field() -> None:
    item = exchange_item("hyperliquid")

    assert item["name"] == "Hyperliquid"
    assert item["can_test"] is True
    assert item["capabilities"] == {
        "csv": False,
        "api": False,
        "funding": False,
        "orders": False,
        "positions": False,
    }
    [field] = item["config_fields"]
    assert field["name"] == "address"
    assert field["label"] == "Wallet address"
    assert field["type"] == "string"
    assert field["required"] is True
    assert field["pattern"] == "^0x[0-9a-fA-F]{40}$"
    assert "private key" in field["description"]
    assert [row["key"] for row in client().get(EXCHANGES, headers=BEARER).json()["items"]] == [
        "variational",
        "hyperliquid",
    ]


def test_only_hyperliquid_can_check_its_settings() -> None:
    assert isinstance(ADAPTERS["hyperliquid"], ConfigChecker)
    assert not isinstance(ADAPTERS["variational"], ConfigChecker)


@pytest.mark.parametrize("name", ["user", "subAccount"])
def test_an_account_or_sub_account_passes(monkeypatch: pytest.MonkeyPatch, name: str) -> None:
    exchange = connect(monkeypatch, role(name))

    response = check(client())

    assert response.status_code == 200
    assert response.json() == {"ok": True}
    [request] = exchange.requests
    assert str(request.url) == "https://api.hyperliquid.xyz/info"
    assert json.loads(request.content) == {"type": "userRole", "user": ADDRESS.lower()}


@pytest.mark.parametrize(
    ("name", "message"),
    [
        ("missing", "No Hyperliquid account has used this address"),
        ("agent", "This is an agent wallet"),
        ("vault", "This is a vault"),
    ],
)
def test_other_roles_are_refused_with_the_reason(
    monkeypatch: pytest.MonkeyPatch, name: str, message: str
) -> None:
    connect(monkeypatch, role(name))

    response = check(client())

    assert response.status_code == 422
    error = response.json()["error"]
    assert error["code"] == "invalid_request"
    assert error["fields"]["config.address"].startswith(message)


@pytest.mark.parametrize(
    "answer",
    [
        lambda request: httpx.Response(500),
        lambda request: httpx.Response(429),
        lambda request: httpx.Response(200, text="not json"),
        lambda request: httpx.Response(200, json={}),
        lambda request: httpx.Response(200, json=[]),
        lambda request: httpx.Response(200, json={"role": 5}),
        lambda request: httpx.Response(200, json={"role": "somethingNew"}),
        refuse_to_connect,
    ],
    ids=["500", "429", "not-json", "no-role", "list", "role-not-text", "new-role", "no-connection"],
)
def test_an_exchange_that_cannot_be_asked_blocks_the_check(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture, answer: Answer
) -> None:
    connect(monkeypatch, answer)
    caplog.set_level(logging.DEBUG)

    response = check(client())

    assert response.status_code == 503
    assert response.json()["error"]["code"] == "exchange_unreachable"
    assert ADDRESS.lower() not in response.text.lower()
    assert ADDRESS.lower() not in caplog.text.lower()


@pytest.mark.parametrize("key", [PRIVATE_KEY, PRIVATE_KEY[2:], "0x123", "", 7])
def test_a_key_or_bad_address_never_reaches_the_exchange(
    monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture, key: object
) -> None:
    exchange = connect(monkeypatch)
    caplog.set_level(logging.DEBUG)

    response = check(client(), key)

    assert response.status_code == 422
    assert "config.address" in response.json()["error"]["fields"]
    assert exchange.requests == []
    assert PRIVATE_KEY[2:] not in response.text
    assert PRIVATE_KEY[2:] not in caplog.text


def test_an_unknown_setting_is_refused(monkeypatch: pytest.MonkeyPatch) -> None:
    exchange = connect(monkeypatch)

    response = client().post(
        CHECK,
        json={
            "exchange": "hyperliquid",
            "config": {"address": ADDRESS, "private_key": PRIVATE_KEY},
        },
        headers=BEARER,
    )

    assert response.status_code == 422
    assert PRIVATE_KEY not in response.text
    assert exchange.requests == []


@pytest.mark.parametrize(
    ("exchange", "status", "code"),
    [
        ("variational", 409, "test_not_supported"),
        ("nowhere", 422, "unknown_exchange"),
    ],
)
def test_the_check_needs_an_exchange_that_can_do_it(exchange: str, status: int, code: str) -> None:
    response = client().post(CHECK, json={"exchange": exchange, "config": {}}, headers=BEARER)

    assert response.status_code == status
    assert response.json()["error"]["code"] == code


def test_the_check_needs_a_login() -> None:
    response = client().post(CHECK, json={"exchange": "hyperliquid", "config": {}})

    assert response.status_code == 401


def test_a_connection_is_created_with_the_lowercase_address(
    monkeypatch: pytest.MonkeyPatch, database_url: str
) -> None:
    exchange = connect(monkeypatch)
    api = client(database_url)

    response = make(api, f"  {ADDRESS} ")

    assert response.status_code == 201
    body = response.json()
    assert body["exchange"] == "hyperliquid"
    assert body["config"] == {"address": ADDRESS.lower()}
    assert body["sync_enabled"] is False
    assert len(exchange.requests) == 1
    assert api.get(f"{CONNECTIONS}/{body['id']}", headers=BEARER).json() == body


@pytest.mark.parametrize(
    "answer",
    [role("missing"), role("agent"), lambda request: httpx.Response(503), refuse_to_connect],
    ids=["missing", "agent", "down", "no-connection"],
)
def test_nothing_is_saved_when_the_check_does_not_pass(
    monkeypatch: pytest.MonkeyPatch, database_url: str, answer: Answer
) -> None:
    connect(monkeypatch, answer)
    api = client(database_url)

    assert make(api).status_code in (422, 503)

    assert api.get(CONNECTIONS, headers=BEARER).json() == {"items": []}


def test_a_key_is_never_saved_or_logged(
    monkeypatch: pytest.MonkeyPatch, database_url: str, caplog: pytest.LogCaptureFixture
) -> None:
    exchange = connect(monkeypatch)
    caplog.set_level(logging.DEBUG)
    api = client(database_url)

    response = make(api, PRIVATE_KEY)

    assert response.status_code == 422
    assert PRIVATE_KEY[2:] not in response.text
    assert PRIVATE_KEY[2:] not in caplog.text
    assert exchange.requests == []
    assert api.get(CONNECTIONS, headers=BEARER).json() == {"items": []}


def test_one_live_connection_per_address(
    monkeypatch: pytest.MonkeyPatch, database_url: str
) -> None:
    connect(monkeypatch)
    api = client(database_url)
    first = make(api, ADDRESS, "Main")
    assert first.status_code == 201

    # The same address in other letters is the same address.
    duplicate = make(api, ADDRESS.upper().replace("0X", "0x"), "Again")
    other = make(api, OTHER_ADDRESS, "Sub-account")

    assert duplicate.status_code == 409
    assert duplicate.json()["error"]["code"] == "address_taken"
    assert duplicate.json()["error"]["fields"] == {"config.address": "Already connected"}
    assert other.status_code == 201

    # Deleting frees the address.
    deleted = api.delete(f"{CONNECTIONS}/{first.json()['id']}", headers=BEARER)
    assert deleted.status_code == 204
    assert make(api, ADDRESS, "Back").status_code == 201


def test_changing_to_an_address_in_use_is_refused(
    monkeypatch: pytest.MonkeyPatch, database_url: str
) -> None:
    connect(monkeypatch)
    api = client(database_url)
    make(api, ADDRESS, "Main")
    second = make(api, OTHER_ADDRESS, "Sub-account").json()

    response = api.patch(
        f"{CONNECTIONS}/{second['id']}", json={"config": {"address": ADDRESS}}, headers=BEARER
    )

    assert response.status_code == 409
    assert response.json()["error"]["code"] == "address_taken"


def test_renaming_does_not_ask_the_exchange_again(
    monkeypatch: pytest.MonkeyPatch, database_url: str
) -> None:
    exchange = connect(monkeypatch)
    api = client(database_url)
    created = make(api).json()

    renamed = api.patch(
        f"{CONNECTIONS}/{created['id']}", json={"nickname": "Renamed"}, headers=BEARER
    )

    assert renamed.status_code == 200
    assert renamed.json()["config"] == {"address": ADDRESS.lower()}
    assert len(exchange.requests) == 1


def test_a_new_address_is_checked_before_it_replaces_the_old_one(
    monkeypatch: pytest.MonkeyPatch, database_url: str
) -> None:
    exchange = connect(monkeypatch)
    api = client(database_url)
    created = make(api).json()
    exchange.answer = role("agent")

    response = api.patch(
        f"{CONNECTIONS}/{created['id']}",
        json={"config": {"address": OTHER_ADDRESS}},
        headers=BEARER,
    )

    assert response.status_code == 422
    kept = api.get(f"{CONNECTIONS}/{created['id']}", headers=BEARER).json()
    assert kept["config"] == {"address": ADDRESS.lower()}


def test_nothing_can_be_imported_or_synced(
    monkeypatch: pytest.MonkeyPatch, database_url: str
) -> None:
    connect(monkeypatch)
    api = client(database_url)
    path = f"{CONNECTIONS}/{make(api).json()['id']}"

    upload = api.post(f"{path}/csv/parse", files={"file": ("a.csv", b"id\n1\n")}, headers=BEARER)
    enable = api.patch(path, json={"sync_enabled": True}, headers=BEARER)
    sync = api.post(f"{path}/sync", headers=BEARER)

    assert upload.status_code == 409
    assert upload.json()["error"]["code"] == "csv_not_supported"
    assert enable.status_code == 409
    assert enable.json()["error"]["code"] == "sync_not_supported"
    assert sync.status_code == 409
    assert sync.json()["error"]["code"] == "sync_not_supported"
