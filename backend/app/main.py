from fastapi import FastAPI

from app.api import system
from app.core.settings import Settings, load_settings

API_PREFIX = "/api/v1"


def create_app(settings: Settings | None = None) -> FastAPI:
    settings = settings or load_settings()
    dev = settings.environment == "development"

    app = FastAPI(
        title="DefCoin One API",
        docs_url="/docs" if dev else None,
        redoc_url=None,
        openapi_url="/openapi.json" if dev else None,
    )
    app.include_router(system.root_router)
    app.include_router(system.api_router, prefix=API_PREFIX)
    return app


app = create_app()
