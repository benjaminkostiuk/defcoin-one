import json

from app.cli import OPENAPI_PATH, openapi_document


def test_the_committed_contract_is_current() -> None:
    # After an API change: uv run python -m app.cli export-openapi
    assert OPENAPI_PATH.read_text(encoding="utf-8") == openapi_document()


def test_operation_ids_are_short_and_unique() -> None:
    paths = json.loads(openapi_document())["paths"]
    ids = [operation["operationId"] for path in paths.values() for operation in path.values()]

    assert sorted(ids) == [
        "create_connection",
        "delete_connection",
        "healthz",
        "list_connections",
        "list_exchanges",
        "login",
        "logout",
        "read_connection",
        "read_session",
        "read_status",
        "update_connection",
    ]
