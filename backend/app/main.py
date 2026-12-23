import threading
import time
from collections.abc import AsyncIterator, Awaitable, Callable
from contextlib import asynccontextmanager

from fastapi import APIRouter, Depends, FastAPI, Request, Response
from fastapi.routing import APIRoute

from app.api import (
    auth,
    calendar,
    connections,
    exchanges,
    export,
    images,
    imports,
    journal,
    market_data,
    portfolio,
    records,
    sync,
    system,
    trades,
)
from app.core.auth import require_auth
from app.core.errors import error_responses, register_error_handlers
from app.core.limits import BodyLimitMiddleware, BodyTooLarge, handle_body_too_large
from app.core.settings import Settings, load_settings
from app.db.session import create_db_engine, create_session_factory
from app.marketdata.service import MarketData
from app.marketdata.sources import default_sources
from app.storage.r2 import R2Store

API_PREFIX = "/api/v1"


@asynccontextmanager
async def lifespan(app: FastAPI) -> AsyncIterator[None]:
    yield
    app.state.market_data.close()
    if app.state.db_engine is not None:
        app.state.db_engine.dispose()


def operation_id(route: APIRoute) -> str:
    """Short, stable names for the generated client. Route function names must be unique."""
    return route.name


async def forbid_caching(
    request: Request, call_next: Callable[[Request], Awaitable[Response]]
) -> Response:
    response = await call_next(request)
    # Keeps private data out of the Vercel CDN.
    if request.url.path.startswith("/api/"):
        response.headers["Cache-Control"] = "no-store"
    return response


def create_image_store(settings: Settings) -> R2Store | None:
    # The settings are all set or all unset.
    if (
        settings.r2_endpoint_url is None
        or settings.r2_images_bucket is None
        or settings.r2_images_access_key_id is None
        or settings.r2_images_secret_access_key is None
    ):
        return None
    return R2Store(
        settings.r2_endpoint_url,
        settings.r2_images_bucket,
        settings.r2_images_access_key_id.get_secret_value(),
        settings.r2_images_secret_access_key.get_secret_value(),
    )


def create_app(settings: Settings | None = None) -> FastAPI:
    settings = settings or load_settings()
    dev = settings.environment == "development"

    app = FastAPI(
        title="DefCoin One API",
        docs_url="/docs" if dev else None,
        redoc_url=None,
        openapi_url="/openapi.json" if dev else None,
        lifespan=lifespan,
        generate_unique_id_function=operation_id,
    )
    app.state.settings = settings
    app.state.started_at = time.monotonic()
    app.state.db_engine = (
        create_db_engine(settings.database_url.get_secret_value(), settings.environment)
        if settings.database_url
        else None
    )
    app.state.session_factory = (
        create_session_factory(app.state.db_engine) if app.state.db_engine else None
    )
    app.state.login_lock = threading.Lock()
    app.state.image_store = create_image_store(settings)
    app.state.market_data = MarketData(default_sources())
    register_error_handlers(app)
    app.exception_handler(BodyTooLarge)(handle_body_too_large)
    # The last middleware added runs first, so a refused body still gets the cache header.
    app.add_middleware(BodyLimitMiddleware)
    app.middleware("http")(forbid_caching)

    public = APIRouter(prefix=API_PREFIX, responses=error_responses(422))
    public.include_router(system.public_router)
    public.include_router(auth.public_router)
    # Add new routes here, so they require a session or the API key without further work.
    protected = APIRouter(
        prefix=API_PREFIX,
        dependencies=[Depends(require_auth)],
        responses=error_responses(401, 422),
    )
    protected.include_router(system.router)
    protected.include_router(auth.router)
    protected.include_router(exchanges.router)
    protected.include_router(connections.router)
    protected.include_router(imports.router)
    protected.include_router(sync.router)
    protected.include_router(records.router)
    # Before the trades, whose `/{trade_id}` would otherwise take "unrealized" for an ID.
    protected.include_router(market_data.router)
    protected.include_router(trades.router)
    protected.include_router(journal.router)
    protected.include_router(calendar.router)
    protected.include_router(portfolio.router)
    protected.include_router(images.router)
    protected.include_router(export.router)
    app.include_router(public)
    app.include_router(protected)
    return app


app = create_app()
