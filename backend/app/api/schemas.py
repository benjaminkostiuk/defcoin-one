from datetime import datetime
from typing import Literal

from pydantic import BaseModel, Field, SecretStr

from app.core.auth import AuthMethod
from app.core.settings import Environment


class LoginRequest(BaseModel):
    password: SecretStr = Field(min_length=1, max_length=1024)


class SessionResponse(BaseModel):
    method: AuthMethod
    # None for the API key, which does not expire.
    expires_at: datetime | None


class HealthResponse(BaseModel):
    status: Literal["ok"]


class DatabaseStatus(BaseModel):
    status: Literal["ok", "error", "not_configured"]
    latency_ms: float | None = None


class StatusResponse(BaseModel):
    # "degraded" when any check below is not "ok".
    status: Literal["ok", "degraded"]
    environment: Environment
    uptime_seconds: int
    database: DatabaseStatus
