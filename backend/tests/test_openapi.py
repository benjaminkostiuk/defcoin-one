import json

from app.cli import OPENAPI_PATH, openapi_document


def test_the_committed_contract_is_current() -> None:
    # After an API change: uv run python -m app.cli export-openapi
    assert OPENAPI_PATH.read_text(encoding="utf-8") == openapi_document()


def test_operation_ids_are_short_and_unique() -> None:
    paths = json.loads(openapi_document())["paths"]
    ids = [operation["operationId"] for path in paths.values() for operation in path.values()]

    assert sorted(ids) == [
        "check_connection",
        "create_connection",
        "delete_connection",
        "export_trades",
        "healthz",
        "import_fills",
        "list_cash_events",
        "list_connections",
        "list_exchanges",
        "list_fills",
        "list_instruments",
        "list_strategies",
        "list_sync_runs",
        "list_trades",
        "list_unrealized_pnl",
        "login",
        "logout",
        "parse_csv",
        "read_calendar",
        "read_connection",
        "read_image",
        "read_instrument_price",
        "read_portfolio_pnl",
        "read_session",
        "read_status",
        "read_sync_run",
        "read_trade",
        "read_trade_candles",
        "read_trade_summary",
        "sync_connection",
        "update_connection",
        "update_journal",
        "upload_image",
    ]
