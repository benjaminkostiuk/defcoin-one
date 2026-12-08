"""Pasted screenshots: checked here, kept in private storage, read through a short-lived link."""

import logging
from uuid import UUID, uuid4

from fastapi import APIRouter, Request, UploadFile
from fastapi.responses import RedirectResponse
from sqlalchemy import select

from app.api.schemas import ImageResponse
from app.api.trades import image_response, locked_trade, trade_not_found
from app.core.errors import ApiError, error_responses
from app.db.models import Image, Trade
from app.db.session import database_session
from app.storage.base import ImageStore, StorageError

logger = logging.getLogger(__name__)

router = APIRouter(tags=["images"])

# Below the 8 MiB request limit, leaving room for the form around the file.
MAX_IMAGE_BYTES = 8_000_000
LINK_SECONDS = 300


def image_type(content: bytes) -> tuple[str, str] | None:
    """(content type, extension) from the first bytes. What the client claims is ignored.

    Only formats that cannot carry script, so no SVG.
    """
    if content.startswith(b"\x89PNG\r\n\x1a\n"):
        return "image/png", "png"
    if content.startswith(b"\xff\xd8\xff"):
        return "image/jpeg", "jpg"
    if content.startswith((b"GIF87a", b"GIF89a")):
        return "image/gif", "gif"
    if content[:4] == b"RIFF" and content[8:12] == b"WEBP":
        return "image/webp", "webp"
    return None


def image_store(request: Request) -> ImageStore:
    store: ImageStore | None = request.app.state.image_store
    if store is None:
        raise ApiError(503, "images_not_configured", "Image storage is not set up")
    return store


def storage_failed(error: StorageError) -> ApiError:
    logger.warning("Image storage request failed: %s", error)
    return ApiError(502, "image_storage_unavailable", "Image storage is unavailable")


def discard(store: ImageStore, key: str) -> None:
    """Remove an object that no row points to. Failing leaves a stray file, nothing worse."""
    try:
        store.delete(key)
    except StorageError as error:
        logger.warning("Could not remove the stray object %s: %s", key, error)


@router.post(
    "/trades/{trade_id}/images",
    status_code=201,
    responses=error_responses(403, 404, 413, 415, 502, 503),
)
def upload_image(trade_id: UUID, file: UploadFile, request: Request) -> ImageResponse:
    """Store a PNG, JPEG, GIF or WebP of up to 8 MB for this trade's notes."""
    store = image_store(request)
    # One byte over the limit is enough to know the file is too large.
    content = file.file.read(MAX_IMAGE_BYTES + 1)
    if len(content) > MAX_IMAGE_BYTES:
        raise ApiError(413, "image_too_large", "An image can be at most 8 MB")
    kind = image_type(content)
    if kind is None:
        raise ApiError(415, "unsupported_image", "Only PNG, JPEG, GIF and WebP images are accepted")
    content_type, extension = kind

    factory = request.app.state.session_factory
    with database_session(factory) as db:
        # Checked before uploading, so a wrong ID stores nothing.
        if db.scalar(select(Trade.id).where(Trade.id == trade_id)) is None:
            raise trade_not_found()

    image_id = uuid4()
    key = f"images/{image_id}.{extension}"
    # No database connection or lock is held while the file travels.
    try:
        store.put(key, content, content_type)
    except StorageError as error:
        raise storage_failed(error) from None

    try:
        with database_session(factory) as db, db.begin():
            locked_trade(db, trade_id)
            image = Image(
                id=image_id,
                trade_id=trade_id,
                object_key=key,
                content_type=content_type,
                byte_size=len(content),
            )
            db.add(image)
            db.flush()
            response = image_response(image)
    except Exception:
        discard(store, key)
        raise
    return response


@router.get(
    "/images/{image_id}",
    status_code=307,
    response_class=RedirectResponse,
    responses=error_responses(404, 502, 503),
)
def read_image(image_id: UUID, request: Request) -> RedirectResponse:
    """Redirect to a link to the file that expires in a few minutes."""
    store = image_store(request)
    with database_session(request.app.state.session_factory) as db:
        key = db.scalar(select(Image.object_key).where(Image.id == image_id))
    if key is None:
        raise ApiError(404, "image_not_found", "There is no such image")
    try:
        return RedirectResponse(store.signed_url(key, LINK_SECONDS), status_code=307)
    except StorageError as error:
        raise storage_failed(error) from None
