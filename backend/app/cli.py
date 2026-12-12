"""Commands: `uv run python -m app.cli <command>`. Two of them use the database."""

import argparse
import getpass
import json
from decimal import Decimal
from pathlib import Path
from uuid import UUID

from app.core.auth import new_token, password_hasher, token_digest
from app.core.numbers import plain_decimal
from app.core.settings import Settings, load_settings
from app.db.models import Instrument
from app.db.session import create_db_engine, create_session_factory
from app.marketdata.base import MarketDataError
from app.marketdata.coinbase import CoinbaseSource
from app.marketdata.service import MappingRefused, MarketData
from app.trades.rebuild import rebuild_all

OPENAPI_PATH = Path(__file__).resolve().parents[2] / "frontend" / "openapi.json"


def hash_password() -> None:
    password = getpass.getpass("New password: ")
    if not password or len(password) > 1024:
        raise SystemExit("The password must be 1 to 1024 characters.")
    if getpass.getpass("Repeat it: ") != password:
        raise SystemExit("The passwords do not match.")
    digest = password_hasher.hash(password)
    print("\nGitHub secret APP_PASSWORD_HASH (no quotes):")
    print(digest)
    print("\nLine for backend/.env (keep the single quotes):")
    print(f"APP_PASSWORD_HASH='{digest}'")


def generate_api_key() -> None:
    key = new_token()
    print("API key, shown only now. Keep it in your password manager:")
    print(key)
    print("\nAPI_KEY_HASH, for the GitHub secret and backend/.env:")
    print(token_digest(key).hex())


def openapi_document() -> str:
    """The API contract. Built with empty settings, so it needs no database or secrets."""
    # Imported here: app.main builds an app from the environment on import, which the
    # commands that set up that environment must not depend on.
    from app.main import create_app

    return json.dumps(create_app(Settings()).openapi(), indent=2) + "\n"


def export_openapi() -> None:
    OPENAPI_PATH.write_text(openapi_document(), encoding="utf-8")
    print(f"Wrote {OPENAPI_PATH}")


def rebuild_trades() -> None:
    """Work out every trade again from the stored records. Safe to run at any time."""
    settings = load_settings()
    if settings.database_url is None:
        raise SystemExit("Set DATABASE_URL.")
    engine = create_db_engine(settings.database_url.get_secret_value(), settings.environment)
    try:
        count = 0
        for result in rebuild_all(create_session_factory(engine)):
            count += 1
            deleted = " (deleted)" if result.deleted else ""
            print(
                f"{result.nickname}{deleted}: {result.closed} closed, {result.open} open, "
                f"net PnL {plain_decimal(result.net_pnl)}"
            )
        print(f"Rebuilt {count} connection(s).")
    finally:
        engine.dispose()


def map_instrument(instrument_id: UUID, product_id: str, multiplier: Decimal, force: bool) -> None:
    """Choose by hand which Coinbase product draws an instrument's chart."""
    settings = load_settings()
    if settings.database_url is None:
        raise SystemExit("Set DATABASE_URL.")
    engine = create_db_engine(settings.database_url.get_secret_value(), settings.environment)
    market_data = MarketData(CoinbaseSource())
    try:
        with create_session_factory(engine)() as db:
            instrument = db.get(Instrument, instrument_id)
            if instrument is None:
                raise SystemExit("There is no such instrument. See GET /api/v1/instruments.")
            try:
                row = market_data.map_manually(db, instrument, product_id, multiplier, force=force)
            except (MappingRefused, MarketDataError) as error:
                raise SystemExit(f"Not mapped: {error}") from None
            print(f"{instrument.native_key} now uses {row.product_id} ({row.market_type}).")
    finally:
        market_data.source.close()
        engine.dispose()


COMMANDS = {
    "export-openapi": export_openapi,
    "hash-password": hash_password,
    "generate-api-key": generate_api_key,
    "rebuild-trades": rebuild_trades,
}


def main(argv: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(prog="python -m app.cli")
    commands = parser.add_subparsers(dest="command", required=True)
    for name in COMMANDS:
        commands.add_parser(name)
    mapper = commands.add_parser("map-instrument", help=map_instrument.__doc__)
    mapper.add_argument("instrument_id", type=UUID)
    mapper.add_argument("product_id", help="for example BTC-USD or BIP-20DEC30-CDE")
    mapper.add_argument(
        "--multiplier",
        type=Decimal,
        default=Decimal(1),
        help="what Coinbase's prices are multiplied by to get the instrument's",
    )
    mapper.add_argument("--force", action="store_true", help="skip the price and liveness checks")
    arguments = parser.parse_args(argv)
    if arguments.command == "map-instrument":
        map_instrument(
            arguments.instrument_id, arguments.product_id, arguments.multiplier, arguments.force
        )
    else:
        COMMANDS[arguments.command]()


if __name__ == "__main__":
    main()
