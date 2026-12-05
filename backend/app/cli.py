"""Commands: `uv run python -m app.cli <command>`. Nothing is sent anywhere."""

import argparse
import getpass
import json
from pathlib import Path

from app.core.auth import new_token, password_hasher, token_digest
from app.core.settings import Settings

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


COMMANDS = {
    "export-openapi": export_openapi,
    "hash-password": hash_password,
    "generate-api-key": generate_api_key,
}


def main(argv: list[str] | None = None) -> None:
    parser = argparse.ArgumentParser(prog="python -m app.cli")
    parser.add_argument("command", choices=sorted(COMMANDS))
    COMMANDS[parser.parse_args(argv).command]()


if __name__ == "__main__":
    main()
