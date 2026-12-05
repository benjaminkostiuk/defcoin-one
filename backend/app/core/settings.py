import os
from typing import Literal

from pydantic import BaseModel, ConfigDict, SecretStr

Environment = Literal["development", "production"]


class Settings(BaseModel):
    # A validation error must never print the values it was given.
    model_config = ConfigDict(hide_input_in_errors=True)

    # Defaults to production so a missing variable never exposes the docs routes.
    environment: Environment = "production"
    # Optional, so the app and its health check still start without a database.
    database_url: SecretStr | None = None


def load_settings() -> Settings:
    return Settings.model_validate(
        {
            "environment": os.environ.get("ENVIRONMENT", "production"),
            "database_url": os.environ.get("DATABASE_URL") or None,
        }
    )
