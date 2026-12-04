from fastapi import APIRouter

from app.api.schemas import HealthResponse, MessageResponse

root_router = APIRouter(tags=["system"])
api_router = APIRouter(tags=["system"])


@root_router.get("/")
def read_root() -> MessageResponse:
    return MessageResponse(message="Hello World")


@api_router.get("/healthz")
def healthz() -> HealthResponse:
    """Liveness check for App Platform. Public, and checks no dependencies."""
    return HealthResponse(status="ok")
