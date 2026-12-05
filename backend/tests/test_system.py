import pytest
from pydantic import ValidationError

from app.cli import main
from app.core.auth import token_digest, verify_password
from app.core.settings import DEVELOPMENT_ORIGINS, Environment, load_settings
from tests.helpers import PASSWORD_HASH, client


def test_healthz_is_ok() -> None:
    response = client().get("/api/v1/healthz")

    assert response.status_code == 200
    assert response.json() == {"status": "ok"}


@pytest.mark.parametrize("path", ["/docs", "/redoc", "/openapi.json"])
def test_docs_are_off_in_production(path: str) -> None:
    assert client().get(path).status_code == 404


@pytest.mark.parametrize("path", ["/docs", "/openapi.json"])
def test_docs_are_on_in_development(path: str) -> None:
    assert client(environment="development").get(path).status_code == 200


def test_environment_defaults_to_production(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("ENVIRONMENT", raising=False)

    assert load_settings().environment == "production"


@pytest.mark.parametrize(
    ("environment", "value", "origins"),
    [
        ("production", None, frozenset()),
        (
            "production",
            "https://a.example/, https://b.example",
            {"https://a.example", "https://b.example"},
        ),
        ("development", None, DEVELOPMENT_ORIGINS),
        ("development", "https://a.example", {"https://a.example"}),
    ],
)
def test_allowed_origins(
    environment: Environment,
    value: str | None,
    origins: frozenset[str],
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("ENVIRONMENT", environment)
    monkeypatch.setenv("ALLOWED_ORIGINS", value or "")

    assert load_settings().allowed_origins == origins


@pytest.mark.parametrize(
    ("variable", "value"),
    [
        ("APP_PASSWORD_HASH", "leak-canary"),
        # What is left of a hash after a shell or template has expanded the "$" parts.
        ("APP_PASSWORD_HASH", "=19=65536,t=3,p=4leak-canary"),
        ("APP_PASSWORD_HASH", "${APP_PASSWORD_HASH}"),
        ("APP_PASSWORD_HASH", PASSWORD_HASH.replace("argon2id", "argon2i")),
        ("API_KEY_HASH", "leak-canary"),
        ("API_KEY_HASH", "${API_KEY_HASH}"),
    ],
)
def test_a_mangled_hash_stops_startup_without_echoing_it(
    variable: str, value: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    monkeypatch.setenv(variable, value)

    with pytest.raises(ValidationError) as error:
        load_settings()

    assert value not in str(error.value)


def test_cli_password_hash_verifies(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    monkeypatch.setattr("getpass.getpass", lambda prompt: "a new password")

    main(["hash-password"])

    output = capsys.readouterr().out
    digest = next(line for line in output.splitlines() if line.startswith("$argon2id$"))
    assert verify_password(digest, "a new password")
    assert "a new password" not in output


def test_cli_api_key_matches_its_hash(capsys: pytest.CaptureFixture[str]) -> None:
    main(["generate-api-key"])

    lines = [line for line in capsys.readouterr().out.splitlines() if line]
    key, digest = lines[1], lines[3]
    assert token_digest(key).hex() == digest
