import pytest
from fastapi.testclient import TestClient

from app.core.settings import Environment, Settings, load_settings
from app.main import create_app


def client(environment: Environment = "production") -> TestClient:
    return TestClient(create_app(Settings(environment=environment)))


def test_root_says_hello() -> None:
    response = client().get("/")

    assert response.status_code == 200
    assert response.json() == {"message": "Hello World"}


def test_healthz_is_ok() -> None:
    response = client().get("/api/v1/healthz")

    assert response.status_code == 200
    assert response.json() == {"status": "ok"}


@pytest.mark.parametrize("path", ["/docs", "/redoc", "/openapi.json"])
def test_docs_are_off_in_production(path: str) -> None:
    assert client().get(path).status_code == 404


@pytest.mark.parametrize("path", ["/docs", "/openapi.json"])
def test_docs_are_on_in_development(path: str) -> None:
    assert client("development").get(path).status_code == 200


def test_environment_defaults_to_production(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("ENVIRONMENT", raising=False)

    assert load_settings().environment == "production"
