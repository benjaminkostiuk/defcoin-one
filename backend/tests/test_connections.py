import json
import logging
from datetime import datetime, timedelta
from typing import Any
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient
from httpx import Response
from pydantic import BaseModel, ConfigDict, Field, StrictBool
from sqlalchemy import create_engine, select
from sqlalchemy.orm import Session

from app.db.models import Connection
from app.db.session import parse_database_url
from app.exchanges.registry import ADAPTERS
from app.exchanges.variational import VariationalAdapter
from tests.helpers import BEARER, ORIGIN, PASSWORD, client

CONNECTIONS = "/api/v1/connections"
EXCHANGES = "/api/v1/exchanges"
LOGIN = "/api/v1/auth/login"
UNREACHABLE = "postgresql://someuser:leak-canary@127.0.0.1:1/postgres"
DEFAULT_CONFIG = {"flag": True}


class StandInConfig(BaseModel):
    model_config = ConfigDict(extra="forbid")

    flag: StrictBool = Field(default=True, title="A setting")


# Variational has no setting, so config handling is tested against a stand-in that does.
@pytest.fixture
def with_a_setting(monkeypatch: pytest.MonkeyPatch) -> None:
    adapter = VariationalAdapter()
    adapter.config_model = StandInConfig
    monkeypatch.setitem(ADAPTERS, "variational", adapter)


def create(api: TestClient, nickname: str = "Main", **body: Any) -> Response:
    body = {"exchange": "variational", "nickname": nickname, **body}
    response: Response = api.post(CONNECTIONS, json=body, headers=BEARER)
    return response


def created(api: TestClient, nickname: str = "Main", **body: Any) -> str:
    """The path of a new connection."""
    response = create(api, nickname, **body)
    assert response.status_code == 201, response.text
    return f"{CONNECTIONS}/{response.json()['id']}"


def nicknames(api: TestClient) -> list[str]:
    return [item["nickname"] for item in api.get(CONNECTIONS, headers=BEARER).json()["items"]]


def stored(database_url: str) -> list[Connection]:
    with Session(create_engine(parse_database_url(database_url))) as db:
        return list(db.scalars(select(Connection).order_by(Connection.created_at)))


def send(api: TestClient, method: str, path: str, body: str) -> Response:
    """Send raw JSON, for input the client library would refuse to encode."""
    headers = {**BEARER, "Content-Type": "application/json"}
    response: Response = api.request(method, path, content=body, headers=headers)
    return response


def exchange_item(key: str) -> dict[str, Any]:
    items = client().get(EXCHANGES, headers=BEARER).json()["items"]
    [item] = [item for item in items if item["key"] == key]
    item_: dict[str, Any] = item
    return item_


def test_variational_has_no_settings() -> None:
    # No database: the list comes from code, and the API key needs no session lookup.
    assert exchange_item("variational") == {
        "key": "variational",
        "name": "Variational",
        "capabilities": {
            "csv": True,
            "api": False,
            "funding": False,
            "orders": False,
            "positions": False,
        },
        "config_fields": [],
        "can_test": False,
    }


@pytest.mark.usefixtures("with_a_setting")
def test_exchanges_describe_their_settings() -> None:
    assert exchange_item("variational")["config_fields"] == [
        {
            "name": "flag",
            "label": "A setting",
            "type": "boolean",
            "required": False,
            "default": True,
            "description": None,
            "pattern": None,
        }
    ]


@pytest.mark.parametrize("key", ADAPTERS)
def test_every_adapter_refuses_unknown_settings(key: str) -> None:
    # Config is stored and returned in plain text, so only declared fields may enter it.
    assert ADAPTERS[key].key == key
    assert ADAPTERS[key].config_model.model_config.get("extra") == "forbid"


def test_create_read_and_list(database_url: str) -> None:
    api = client(database_url)
    assert api.get(CONNECTIONS, headers=BEARER).json() == {"items": []}

    response = create(api, "Variational main")

    assert response.status_code == 201
    body = response.json()
    assert body == {
        "id": body["id"],
        "exchange": "variational",
        "nickname": "Variational main",
        "config": {},
        "sync_enabled": False,
        "last_success_at": None,
        "created_at": body["created_at"],
    }
    assert datetime.fromisoformat(body["created_at"]).utcoffset() == timedelta(0)
    create(api, "Second")
    assert api.get(f"{CONNECTIONS}/{body['id']}", headers=BEARER).json() == body
    assert nicknames(api) == ["Variational main", "Second"]


def test_the_removed_cost_setting_is_refused(database_url: str) -> None:
    response = create(client(database_url), config={"assume_zero_costs": True})

    assert response.status_code == 422
    assert list(response.json()["error"]["fields"]) == ["config.assume_zero_costs"]
    assert stored(database_url) == []


def test_delete_hides_the_connection_and_keeps_the_row(database_url: str) -> None:
    api = client(database_url)
    path = created(api, "Main")

    assert api.delete(path, headers=BEARER).status_code == 204

    assert nicknames(api) == []
    for method, body in (("GET", None), ("PATCH", {"nickname": "Back"}), ("DELETE", None)):
        response = api.request(method, path, json=body, headers=BEARER)
        assert response.status_code == 404, method
        assert response.json()["error"]["code"] == "connection_not_found"
    [row] = stored(database_url)
    assert row.nickname == "Main"
    assert row.deleted_at is not None
    # The nickname is free again.
    assert create(api, "main").status_code == 201


@pytest.mark.parametrize(
    ("nickname", "saved"),
    [
        ("Main", "Main"),
        ("  Main  ", "Main"),
        ("x" * 64, "x" * 64),
        ("  " + "x" * 64 + "  ", "x" * 64),
        ("Ünïcode 🚀", "Ünïcode 🚀"),
        ("", None),
        ("   ", None),
        ("x" * 65, None),
        ("a\u0000b", None),
        ("a\nb", None),
        ("a\u007fb", None),
        ("a\ud800b", None),
        (None, None),
        (5, None),
    ],
)
def test_nicknames(nickname: object, saved: str | None, database_url: str) -> None:
    api = client(database_url)
    path = created(api, "Before")
    # Sent as raw JSON so the lone surrogate reaches the server as an escape.
    new = json.dumps({"exchange": "variational", "nickname": nickname})
    rename = json.dumps({"nickname": nickname})

    responses = [send(api, "POST", CONNECTIONS, new), send(api, "PATCH", path, rename)]

    if saved is None:
        for response in responses:
            assert response.status_code == 422, response.text
            assert list(response.json()["error"]["fields"]) == ["nickname"]
        assert nicknames(api) == ["Before"]
    else:
        assert responses[0].json()["nickname"] == saved
        # The rename clashes with the connection just created.
        assert responses[1].status_code == 409


@pytest.mark.parametrize("taken", ["Main", "main", "MAIN", " Main "])
def test_a_nickname_can_be_used_once(taken: str, database_url: str) -> None:
    api = client(database_url)
    created(api, "Main")
    other = created(api, "Other")

    for response in (
        create(api, taken),
        api.patch(other, json={"nickname": taken}, headers=BEARER),
    ):
        assert response.status_code == 409
        assert response.json()["error"]["code"] == "nickname_taken"
        assert response.json()["error"]["fields"] == {"nickname": "Already in use"}
    assert nicknames(api) == ["Main", "Other"]


def test_a_connection_can_change_the_case_of_its_own_nickname(database_url: str) -> None:
    api = client(database_url)
    path = created(api, "main")

    assert api.patch(path, json={"nickname": "Main"}, headers=BEARER).status_code == 200
    assert nicknames(api) == ["Main"]


@pytest.mark.parametrize(
    ("changes", "nickname", "config"),
    [
        ({}, "Main", {"flag": False}),
        ({"nickname": "Renamed"}, "Renamed", {"flag": False}),
        ({"sync_enabled": False}, "Main", {"flag": False}),
        ({"config": {"flag": False}}, "Main", {"flag": False}),
        # The whole object is replaced, so a key left out returns to its default.
        ({"config": {}}, "Main", DEFAULT_CONFIG),
    ],
)
@pytest.mark.usefixtures("with_a_setting")
def test_updates(
    changes: dict[str, Any], nickname: str, config: dict[str, bool], database_url: str
) -> None:
    api = client(database_url)
    path = created(api, "Main", config={"flag": False})

    response = api.patch(path, json=changes, headers=BEARER)

    assert response.status_code == 200
    assert response.json() == api.get(path, headers=BEARER).json()
    assert response.json()["nickname"] == nickname
    assert response.json()["config"] == config
    assert response.json()["sync_enabled"] is False


def test_updated_at_moves_only_when_something_changes(database_url: str) -> None:
    api = client(database_url)
    path = created(api, "Main")
    [before] = stored(database_url)

    api.patch(path, json={}, headers=BEARER)
    [untouched] = stored(database_url)
    api.patch(path, json={"nickname": "Renamed"}, headers=BEARER)
    [renamed] = stored(database_url)

    assert untouched.updated_at == before.updated_at
    assert renamed.updated_at > before.updated_at


@pytest.mark.parametrize(
    ("changes", "status_code", "code", "field"),
    [
        ({"sync_enabled": True}, 409, "sync_not_supported", None),
        ({"sync_enabled": "false"}, 422, "invalid_request", "sync_enabled"),
        ({"sync_enabled": None}, 422, "invalid_request", "sync_enabled"),
        ({"nickname": None}, 422, "invalid_request", "nickname"),
        ({"config": None}, 422, "invalid_request", "config"),
        ({"config": []}, 422, "invalid_request", "config"),
        ({"exchange": "variational"}, 422, "invalid_request", "exchange"),
        ({"deleted_at": None}, 422, "invalid_request", "deleted_at"),
        (
            {"config": {"flag": "no"}},
            422,
            "invalid_request",
            "config.flag",
        ),
    ],
)
@pytest.mark.usefixtures("with_a_setting")
def test_refused_updates_change_nothing(
    changes: dict[str, Any], status_code: int, code: str, field: str | None, database_url: str
) -> None:
    api = client(database_url)
    path = created(api, "Main")
    before = api.get(path, headers=BEARER).json()

    # A valid rename in the same request must not be applied either.
    response = api.patch(path, json={"nickname": "Renamed", **changes}, headers=BEARER)

    assert response.status_code == status_code
    assert response.json()["error"]["code"] == code
    if field:
        assert list(response.json()["error"]["fields"]) == [field]
    assert api.get(path, headers=BEARER).json() == before


@pytest.mark.parametrize(
    ("body", "code", "field"),
    [
        ({"exchange": "kraken_spot"}, "unknown_exchange", "exchange"),
        ({"exchange": "Variational"}, "unknown_exchange", "exchange"),
        ({"config": {"flag": 1}}, "invalid_request", "config.flag"),
        ({"config": {"wallet": "0x0"}}, "invalid_request", "config.wallet"),
        ({"config": None}, "invalid_request", "config"),
        ({"sync_enabled": True}, "invalid_request", "sync_enabled"),
    ],
)
@pytest.mark.usefixtures("with_a_setting")
def test_refused_creations_store_nothing(
    body: dict[str, Any], code: str, field: str, database_url: str
) -> None:
    api = client(database_url)

    response = create(api, **body)

    assert response.status_code == 422
    assert response.json()["error"]["code"] == code
    assert list(response.json()["error"]["fields"]) == [field]
    assert stored(database_url) == []


@pytest.mark.parametrize(
    ("connection_id", "status_code", "code"),
    [
        (str(uuid4()), 404, "connection_not_found"),
        ("not-a-uuid", 422, "invalid_request"),
    ],
)
@pytest.mark.parametrize("method", ["GET", "PATCH", "DELETE"])
def test_ids_that_match_nothing(
    method: str, connection_id: str, status_code: int, code: str, database_url: str
) -> None:
    body: dict[str, str] | None = {} if method == "PATCH" else None

    response = client(database_url).request(
        method, f"{CONNECTIONS}/{connection_id}", json=body, headers=BEARER
    )

    assert response.status_code == status_code
    assert response.json()["error"]["code"] == code


@pytest.mark.parametrize(
    ("origin", "allowed"), [(ORIGIN, True), (None, False), ("https://evil.example", False)]
)
def test_session_writes_need_an_allowed_origin(
    origin: str | None, allowed: bool, database_url: str
) -> None:
    api = client(database_url)
    path = created(api, "Main")
    api.post(LOGIN, json={"password": PASSWORD}, headers={"Origin": ORIGIN})
    headers = {"Origin": origin} if origin else {}
    body = {"exchange": "variational", "nickname": "Second"}

    statuses = [
        api.post(CONNECTIONS, json=body, headers=headers).status_code,
        api.patch(path, json={"nickname": "Renamed"}, headers=headers).status_code,
        api.delete(path, headers=headers).status_code,
    ]

    assert statuses == ([201, 200, 204] if allowed else [403, 403, 403])
    assert nicknames(api) == (["Second"] if allowed else ["Main"])


@pytest.mark.parametrize(
    "extra",
    [
        {"credentials": {"api_key": "leak-canary", "api_secret": "leak-canary"}},
        {"api_secret": "leak-canary"},
        {"config": {"api_secret": "leak-canary"}},
        {"config": {"flag": "leak-canary"}},
        {"config": "leak-canary"},
        {"exchange": "leak-canary"},
        {"nickname": ["leak-canary"]},
        {"nickname": "leak-canary" * 10},
    ],
)
@pytest.mark.usefixtures("with_a_setting")
def test_submitted_secrets_go_nowhere(
    extra: dict[str, Any], database_url: str, caplog: pytest.LogCaptureFixture
) -> None:
    caplog.set_level(logging.DEBUG)
    api = client(database_url)
    path = created(api, "Main")
    body = {"exchange": "variational", "nickname": "Second", **extra}

    responses = [create(api, **body), api.patch(path, json=extra, headers=BEARER)]

    for response in responses:
        assert response.status_code == 422
        assert "leak-canary" not in response.text
    assert "leak-canary" not in caplog.text
    [row] = stored(database_url)
    assert (row.nickname, row.config) == ("Main", DEFAULT_CONFIG)


# A field name is echoed back, and a lone surrogate cannot be encoded as UTF-8.
@pytest.mark.parametrize(
    "body",
    [
        '{"exchange": "variational", "nickname": "a", "\\ud800": 1}',
        '{"exchange": "variational", "nickname": "a", "config": {"\\ud800": 1}}',
        '{"exchange": "\\ud800", "nickname": "a"}',
    ],
)
def test_unencodable_input_is_refused_cleanly(body: str, database_url: str) -> None:
    response = send(client(database_url), "POST", CONNECTIONS, body)

    assert response.status_code == 422, response.text


@pytest.mark.parametrize("database_url", [None, UNREACHABLE])
@pytest.mark.parametrize(
    ("method", "path", "body"),
    [
        ("GET", CONNECTIONS, None),
        ("POST", CONNECTIONS, {"exchange": "variational", "nickname": "Main"}),
        ("GET", f"{CONNECTIONS}/{uuid4()}", None),
        ("PATCH", f"{CONNECTIONS}/{uuid4()}", {}),
        ("DELETE", f"{CONNECTIONS}/{uuid4()}", None),
    ],
)
def test_without_a_database(
    method: str, path: str, body: dict[str, str] | None, database_url: str | None
) -> None:
    response = client(database_url).request(method, path, json=body, headers=BEARER)

    assert response.status_code == 503
    assert response.json()["error"]["code"] == "database_unavailable"
    assert "leak-canary" not in response.text
