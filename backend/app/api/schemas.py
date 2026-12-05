from typing import Literal

from pydantic import BaseModel

from app.core.settings import Environment


class MessageResponse(BaseModel):
    message: str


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
