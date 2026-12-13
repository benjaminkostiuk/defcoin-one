"""Commands: `uv run python -m app.cli <command>`. Three of them use the database."""

import argparse
import getpass
import json
from collections.abc import Iterator
from contextlib import contextmanager
from decimal import Decimal
from pathlib import Path
from uuid import UUID

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.core.auth import new_token, password_hasher, token_digest
from app.core.numbers import plain_decimal
from app.core.settings import Settings, load_settings
from app.db.models import Instrument, InstrumentMarketData
from app.db.session import create_db_engine, create_session_factory
from app.marketdata.base import MarketDataError
from app.marketdata.service import MappingRefused, MarketData
from app.marketdata.sources import default_sources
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


@contextmanager
def market_data_session() -> Iterator[tuple[Session, MarketData]]:
    settings = load_settings()
    if settings.database_url is None:
        raise SystemExit("Set DATABASE_URL.")
    engine = create_db_engine(settings.database_url.get_secret_value(), settings.environment)
    market_data = MarketData(default_sources())
    try:
        with create_session_factory(engine)() as db:
            yield db, market_data
    finally:
        market_data.close()
        engine.dispose()


def map_instrument(
    instrument_id: UUID, product_id: str, multiplier: Decimal, provider: str, force: bool
) -> None:
    """Choose by hand which source's product draws an instrument's chart."""
    with market_data_session() as (db, market_data):
        instrument = db.get(Instrument, instrument_id)
        if instrument is None:
            raise SystemExit("There is no such instrument. See GET /api/v1/instruments.")
        try:
            row = market_data.map_manually(
                db, instrument, product_id, multiplier, provider=provider, force=force
            )
        except (MappingRefused, MarketDataError) as error:
            raise SystemExit(f"Not mapped: {error}") from None
        name = market_data.source(row.provider).name
        print(f"{instrument.native_key} now uses {name} {row.product_id} ({row.market_type}).")


def rematch_instruments(asset: str | None) -> None:
    """Match again, from the preferred source, every instrument not mapped by hand."""
    with market_data_session() as (db, market_data):
        query = select(Instrument).order_by(Instrument.exchange, Instrument.native_key)
        if asset is not None:
            query = query.where(Instrument.base_asset == asset)
        instruments = db.scalars(query).all()
        if not instruments:
            raise SystemExit("There is no such instrument.")
        for instrument in instruments:
            key = instrument.native_key
            stored = db.get(InstrumentMarketData, instrument.id)
            if stored is not None and stored.match_source == "manual":
                print(f"{key} is mapped by hand to {stored.product_id}. Left as it is.")
                continue
            try:
                resolved = market_data.resolve(db, instrument, rematch=True)
            except MarketDataError as error:
                raise SystemExit(f"Stopped at {key}, which is unchanged: {error}") from None
            row = resolved.mapping
            if row.product_id is None:
                print(f"{key} has no chart: {row.reason}")
            else:
                print(f"{key} now uses {resolved.source} {row.product_id} ({row.market_type})")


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
    mapper.add_argument("product_id", help="for example BTC-USD, or BTCUSDT on Binance")
    mapper.add_argument("--provider", choices=("coinbase", "binance"), default="coinbase")
    mapper.add_argument(
        "--multiplier",
        type=Decimal,
        default=Decimal(1),
        help="what the source's prices are multiplied by to get the instrument's",
    )
    mapper.add_argument("--force", action="store_true", help="skip the price and liveness checks")
    rematcher = commands.add_parser("rematch-instruments", help=rematch_instruments.__doc__)
    rematcher.add_argument("--asset", help="only instruments for this asset, for example BTC")
    arguments = parser.parse_args(argv)
    if arguments.command == "map-instrument":
        map_instrument(
            arguments.instrument_id,
            arguments.product_id,
            arguments.multiplier,
            arguments.provider,
            arguments.force,
        )
    elif arguments.command == "rematch-instruments":
        rematch_instruments(arguments.asset)
    else:
        COMMANDS[arguments.command]()


if __name__ == "__main__":
    main()
