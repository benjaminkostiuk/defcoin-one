"""Uploading and reading screenshots. Storage is faked; R2 itself is never contacted."""

import logging
from collections.abc import Callable
from typing import cast
from urllib.parse import parse_qs, urlsplit
from uuid import UUID, uuid4

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from httpx import Response
from sqlalchemy import delete, select

from app.api.images import MAX_IMAGE_BYTES
from app.core.limits import MAX_BODY_BYTES
from app.core.settings import Settings, load_settings
from app.db.models import Image, Trade
from app.storage.base import ImageStore, StorageError
from app.storage.r2 import R2Store
from tests.helpers import BEARER, client
from tests.test_imports import database
from tests.trade_helpers import add_trade, get

PNG = b"\x89PNG\r\n\x1a\n" + b"pixels"
R2 = {
    "R2_ENDPOINT_URL": "https://account.r2.example",
    "R2_IMAGES_BUCKET": "images",
    # R2's access key IDs are 32 characters.
    "R2_IMAGES_ACCESS_KEY_ID": "leak-canary".ljust(32, "0"),
    "R2_IMAGES_SECRET_ACCESS_KEY": "secret-leak-canary",
}


class FakeStore:
    def __init__(self) -> None:
        self.objects: dict[str, tuple[bytes, str]] = {}
        self.fails = False
        self.after_put: Callable[[], None] = lambda: None

    def check(self) -> None:
        if self.fails:
            raise StorageError("403")

    def put(self, key: str, content: bytes, content_type: str) -> None:
        if self.fails:
            raise StorageError("AccessDenied")
        self.objects[key] = (content, content_type)
        self.after_put()

    def delete(self, key: str) -> None:
        del self.objects[key]

    def signed_url(self, key: str, seconds: int) -> str:
        return f"https://account.r2.example/images/{key}?expires={seconds}"


def with_store(api: TestClient, store: ImageStore | None) -> None:
    cast(FastAPI, api.app).state.image_store = store


def upload(api: TestClient, trade_id: object, content: bytes, name: str = "a.png") -> Response:
    response: Response = api.post(
        f"/api/v1/trades/{trade_id}/images",
        files={"file": (name, content, "image/png")},
        headers=BEARER,
    )
    return response


def ready(database_url: str) -> tuple[TestClient, FakeStore, UUID]:
    api = client(database_url)
    store = FakeStore()
    with_store(api, store)
    return api, store, add_trade(database_url)


def stored_rows(database_url: str) -> list[Image]:
    with database(database_url) as db:
        return list(db.scalars(select(Image)))


@pytest.mark.parametrize(
    ("content", "content_type", "extension"),
    [
        (PNG, "image/png", "png"),
        (b"\xff\xd8\xff\xe0data", "image/jpeg", "jpg"),
        (b"GIF89adata", "image/gif", "gif"),
        (b"GIF87adata", "image/gif", "gif"),
        (b"RIFF\x00\x00\x00\x00WEBPdata", "image/webp", "webp"),
    ],
)
def test_upload(content: bytes, content_type: str, extension: str, database_url: str) -> None:
    api, store, trade_id = ready(database_url)

    # The name and the claimed type are ignored.
    response = upload(api, trade_id, content, name="../../evil.svg")

    assert response.status_code == 201, response.text
    body = response.json()
    assert body["url"] == f"/api/v1/images/{body['id']}"
    assert (body["content_type"], body["byte_size"]) == (content_type, len(content))
    key = f"images/{body['id']}.{extension}"
    assert store.objects == {key: (content, content_type)}
    assert get(api, f"trades/{trade_id}")["images"] == [body]


@pytest.mark.parametrize(
    "content",
    [
        b"",
        b"<svg xmlns='http://www.w3.org/2000/svg'></svg>",
        b"<?xml version='1.0'?><svg/>",
        b"<html><script>alert(1)</script></html>",
        b"RIFF\x00\x00\x00\x00WAVEdata",
        b" " + PNG,
    ],
)
def test_other_files_are_refused(content: bytes, database_url: str) -> None:
    api, store, trade_id = ready(database_url)

    response = upload(api, trade_id, content)

    assert response.status_code == 415
    assert response.json()["error"]["code"] == "unsupported_image"
    assert store.objects == {} and stored_rows(database_url) == []


@pytest.mark.parametrize(
    ("size", "status_code", "code"),
    [
        (MAX_IMAGE_BYTES, 201, None),
        (MAX_IMAGE_BYTES + 1, 413, "image_too_large"),
        (MAX_BODY_BYTES + 1, 413, "request_too_large"),
    ],
)
def test_size_limit(size: int, status_code: int, code: str | None, database_url: str) -> None:
    api, store, trade_id = ready(database_url)

    response = upload(api, trade_id, PNG.ljust(size, b"\0"))

    assert response.status_code == status_code
    assert len(store.objects) == (1 if status_code == 201 else 0)
    if code:
        assert response.json()["error"]["code"] == code


def test_an_unknown_trade_stores_nothing(database_url: str) -> None:
    api, store, _ = ready(database_url)

    response = upload(api, uuid4(), PNG)

    assert response.status_code == 404
    assert store.objects == {}


def test_a_storage_failure_leaves_no_row(
    database_url: str, caplog: pytest.LogCaptureFixture
) -> None:
    api, store, trade_id = ready(database_url)
    store.fails = True

    response = upload(api, trade_id, PNG)

    assert response.status_code == 502
    assert response.json()["error"]["code"] == "image_storage_unavailable"
    assert stored_rows(database_url) == []
    assert "AccessDenied" in caplog.text


def test_a_trade_that_disappears_during_the_upload(database_url: str) -> None:
    api, store, trade_id = ready(database_url)

    def remove_trade() -> None:
        with database(database_url) as db, db.begin():
            db.execute(delete(Trade).where(Trade.id == trade_id))

    store.after_put = remove_trade

    response = upload(api, trade_id, PNG)

    assert response.status_code == 404
    # The file that no row points to is removed again.
    assert store.objects == {} and stored_rows(database_url) == []


def test_reading_redirects_to_a_short_lived_link(database_url: str) -> None:
    api, store, trade_id = ready(database_url)
    url = upload(api, trade_id, PNG).json()["url"]

    response = api.get(url, headers=BEARER, follow_redirects=False)

    assert response.status_code == 307
    (key,) = store.objects
    assert response.headers["location"] == store.signed_url(key, 300)
    assert response.headers["cache-control"] == "no-store"


@pytest.mark.parametrize(
    ("headers", "image_id", "status_code"),
    [({}, None, 401), (BEARER, uuid4(), 404), (BEARER, "not-an-id", 422)],
)
def test_reading_needs_login_and_a_known_image(
    headers: dict[str, str], image_id: object, status_code: int, database_url: str
) -> None:
    api, _, trade_id = ready(database_url)
    known = upload(api, trade_id, PNG).json()["id"]

    response = api.get(
        f"/api/v1/images/{image_id or known}", headers=headers, follow_redirects=False
    )

    assert response.status_code == status_code
    assert "location" not in response.headers


@pytest.mark.parametrize("method", ["POST", "GET"])
def test_without_storage(method: str, database_url: str) -> None:
    api = client(database_url)
    trade_id = add_trade(database_url)

    if method == "POST":
        response = upload(api, trade_id, PNG)
    else:
        response = api.get(f"/api/v1/images/{uuid4()}", headers=BEARER)

    assert response.status_code == 503
    assert response.json()["error"]["code"] == "images_not_configured"


@pytest.mark.parametrize(
    ("fails", "storage", "overall"),
    [(False, "ok", "ok"), (True, "error", "degraded"), (None, "not_configured", "degraded")],
)
def test_status_reports_image_storage(
    fails: bool | None,
    storage: str,
    overall: str,
    database_url: str,
    caplog: pytest.LogCaptureFixture,
) -> None:
    api = client(database_url)
    if fails is not None:
        store = FakeStore()
        store.fails = fails
        with_store(api, store)

    body = get(api, "status")

    assert body["status"] == overall
    assert body["database"]["status"] == "ok"
    assert body["image_storage"]["status"] == storage
    assert (body["image_storage"]["latency_ms"] is not None) is (storage == "ok")
    assert ("Image storage check failed" in caplog.text) is (storage == "error")


def test_an_unreachable_service_fails_the_check_at_once() -> None:
    store = R2Store("https://127.0.0.1:1", "images", "access", "secret")

    with pytest.raises(StorageError) as error:
        store.check()

    assert "127.0.0.1" not in str(error.value)
    assert store.checker.meta.config.retries["total_max_attempts"] == 1


def test_a_signed_link_is_made_without_calling_r2() -> None:
    store = R2Store("https://account.r2.example", "images", "access", "secret")

    link = urlsplit(store.signed_url("images/a.png", 300))

    assert (link.scheme, link.netloc, link.path) == (
        "https",
        "account.r2.example",
        "/images/images/a.png",
    )
    query = parse_qs(link.query)
    assert query["X-Amz-Expires"] == ["300"]
    assert query["X-Amz-Algorithm"] == ["AWS4-HMAC-SHA256"]
    assert "secret" not in link.query


def test_an_unreachable_service_is_reported_without_its_address(
    caplog: pytest.LogCaptureFixture,
) -> None:
    caplog.set_level(logging.WARNING)
    # Nothing listens on port 1.
    store = R2Store("https://127.0.0.1:1", "images", "access", "secret")

    with pytest.raises(StorageError) as error:
        store.put("images/a.png", PNG, "image/png")

    assert "127.0.0.1" not in str(error.value)
    assert error.value.__suppress_context__


@pytest.mark.parametrize(
    ("changes", "configured"),
    [
        ({}, True),
        (dict.fromkeys(R2, ""), False),
        ({"R2_ENDPOINT_URL": "https://account.r2.example/"}, True),
        ({"R2_ENDPOINT_URL": " https://account.r2.example\n"}, True),
    ],
)
def test_storage_settings(
    changes: dict[str, str], configured: bool, monkeypatch: pytest.MonkeyPatch
) -> None:
    for name, value in {**R2, **changes}.items():
        monkeypatch.setenv(name, value)

    settings = load_settings()

    assert settings.r2_endpoint_url == ("https://account.r2.example" if configured else None)
    assert "leak-canary" not in repr(settings)


@pytest.mark.parametrize(
    "changes",
    [
        *({name: ""} for name in R2),
        {"R2_ENDPOINT_URL": "http://account.r2.example"},
        # What the dashboard shows for a bucket.
        {"R2_ENDPOINT_URL": "https://account.r2.example/images"},
        # The token's value in place of its Access Key ID.
        {"R2_IMAGES_ACCESS_KEY_ID": "leak-canary".ljust(53, "x")},
    ],
)
def test_bad_storage_settings_stop_the_app(
    changes: dict[str, str], monkeypatch: pytest.MonkeyPatch
) -> None:
    for name, value in {**R2, **changes}.items():
        monkeypatch.setenv(name, value)

    with pytest.raises(ValueError) as error:
        load_settings()

    assert "leak-canary" not in str(error.value)


def test_settings_default_to_no_storage() -> None:
    assert Settings().r2_endpoint_url is None
