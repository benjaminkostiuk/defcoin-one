import time
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

from fastapi import FastAPI

from app.api import system
from app.core.settings import Settings, load_settings
from app.db.session import create_db_engine

API_PREFIX = "/api/v1"


@asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncIterator[None]:
    yield
    if app.state.db_engine is not None:
        app.state.db_engine.dispose()


def create_app(settings: Settings | None = None) -> FastAPI:
    settings = settings or load_settings()
    dev = settings.environment == "development"

    app = FastAPI(
        title="DefCoin One API",
        docs_url="/docs" if dev else None,
        redoc_url=None,
        openapi_url="/openapi.json" if dev else None,
        lifespan=lifespan,
    )
    app.state.settings = settings
    app.state.started_at = time.monotonic()
    app.state.db_engine = (
        create_db_engine(settings.database_url.get_secret_value(), settings.environment)
        if settings.database_url
        else None
    )
    app.include_router(system.root_router)
    app.include_router(system.api_router, prefix=API_PREFIX)
    return app


app = create_app()
