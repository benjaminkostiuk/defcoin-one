"""Commands: `uv run python -m app.cli <command>`. Only rebuild-trades uses the database."""

import argparse
import getpass
import json
from pathlib import Path

from app.core.auth import new_token, password_hasher, token_digest
from app.core.numbers import plain_decimal
from app.core.settings import Settings, load_settings
from app.db.session import create_db_engine, create_session_factory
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


COMMANDS = {
    "export-openapi": export_openapi,
    "hash-password": hash_password,
    "generate-api-key": generate_api_key,
    "rebuild-trades": rebuild_trades,
}


def main(argv: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(prog="python -m app.cli")
    parser.add_argument("command", choices=sorted(COMMANDS))
    COMMANDS[parser.parse_args(argv).command]()


if __name__ == "__main__":
    main()
