import os
from typing import Literal

from pydantic import BaseModel

Environment = Literal["development", "production"]


class Settings(BaseModel):
    # Defaults to production so a missing variable never exposes the docs routes.
    environment: Environment = "production"


def load_settings() -> Settings:
    return Settings.model_validate({"environment": os.environ.get("ENVIRONMENT", "production")})
