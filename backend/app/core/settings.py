import os
import re
from typing import Literal

from argon2 import Type, extract_parameters
from argon2.exceptions import InvalidHashError
from pydantic import BaseModel, ConfigDict, SecretStr, field_validator

Environment = Literal["development", "production"]

# The Vite dev server and the backend's own /docs page.
DEVELOPMENT_ORIGINS = frozenset(
    f"http://{host}:{port}" for host in ("localhost", "127.0.0.1") for port in (5173, 8000)
)


class Settings(BaseModel):
    # A validation error must never print the values it was given.
    model_config = ConfigDict(hide_input_in_errors=True)

    # Defaults to production so a missing variable never exposes the docs routes.
    environment: Environment = "production"
    # Optional, so the app and its health check still start without a database.
    database_url: SecretStr | None = None
    # Argon2id hash of the login password. Unset turns login off.
    app_password_hash: SecretStr | None = None
    # SHA-256 of the script API key, in hex. Unset turns key access off.
    api_key_hash: SecretStr | None = None
    # Origins a browser may log in and write from. Empty allows none.
    allowed_origins: frozenset[str] = frozenset()

    # A mangled hash stops the app at startup, so a bad deploy fails where it is visible.
    @field_validator("app_password_hash")
    @classmethod
    def check_password_hash(cls, value: SecretStr | None) -> SecretStr | None:
        if value is None:
            return None
        try:
            parameters = extract_parameters(value.get_secret_value())
        except InvalidHashError:
            parameters = None
        if parameters is None or parameters.type is not Type.ID:
            raise ValueError("APP_PASSWORD_HASH is not an Argon2id hash")
        return value

    @field_validator("api_key_hash")
    @classmethod
    def check_api_key_hash(cls, value: SecretStr | None) -> SecretStr | None:
        if value is None:
            return None
        digest = value.get_secret_value().lower()
        if not re.fullmatch(r"[0-9a-f]{64}", digest):
            raise ValueError("API_KEY_HASH is not a SHA-256 hash in hex")
        return SecretStr(digest)


def load_settings() -> Settings:
    environment = os.environ.get("ENVIRONMENT", "production")
    origins = frozenset(
        origin.strip().rstrip("/")
        for origin in os.environ.get("ALLOWED_ORIGINS", "").split(",")
        if origin.strip()
    )
    if not origins and environment == "development":
        origins = DEVELOPMENT_ORIGINS
    return Settings.model_validate(
        {
            "environment": environment,
            "database_url": os.environ.get("DATABASE_URL") or None,
            "app_password_hash": os.environ.get("APP_PASSWORD_HASH") or None,
            "api_key_hash": os.environ.get("API_KEY_HASH") or None,
            "allowed_origins": origins,
        }
    )
