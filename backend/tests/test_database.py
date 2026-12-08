from pathlib import Path

import psycopg
import pytest
from sqlalchemy import UniqueConstraint, create_engine, inspect
from sqlalchemy.dialects import postgresql

from app.core.settings import Environment, load_settings
from app.db.models import Base
from app.db.session import (
    connect_args,
    create_db_engine,
    parse_database_url,
    root_certificates,
)
from tests.conftest import SCRIPTS
from tests.helpers import BEARER, client


# Nothing listens on port 1, so connecting fails at once.
@pytest.mark.parametrize(
    ("database_url", "database_status", "logs_a_failure"),
    [
        (None, "not_configured", False),
        ("postgresql://someuser:leak-canary@127.0.0.1:1/postgres", "error", True),
    ],
)
def test_status_without_a_working_database(
    database_url: str | None,
    database_status: str,
    logs_a_failure: bool,
    caplog: pytest.LogCaptureFixture,
) -> None:
    response = client(database_url).get("/api/v1/status", headers=BEARER)
    body = response.json()

    assert response.status_code == 200
    assert body["status"] == "degraded"
    assert body["environment"] == "production"
    assert body["uptime_seconds"] >= 0
    assert body["database"] == {"status": database_status, "latency_ms": None}
    for private in ("leak-canary", "someuser", "127.0.0.1"):
        assert private not in response.text
    assert ("Database check failed" in caplog.text) is logs_a_failure
    assert "leak-canary" not in caplog.text


def test_healthz_ignores_a_broken_database() -> None:
    broken = client("postgresql://someuser:pw@127.0.0.1:1/postgres")

    assert broken.get("/api/v1/healthz").status_code == 200


@pytest.mark.parametrize("scheme", ["postgres", "postgresql", "postgresql+psycopg"])
def test_url_uses_psycopg_3(scheme: str) -> None:
    engine = create_db_engine(f"{scheme}://u:p@db.example:6432/postgres", "production")

    assert engine.url.drivername == "postgresql+psycopg"


@pytest.mark.parametrize(
    ("environment", "query", "sslmode"),
    [
        ("production", "", "verify-full"),
        ("production", "?sslmode=disable", "verify-full"),
        ("production", "?sslmode=require", "verify-full"),
        ("development", "", "verify-full"),
        # A pasted string with sslrootcert=system must not undo the certificate file.
        ("development", "?sslmode=verify-full&sslrootcert=system", "verify-full"),
        # None: the app adds nothing, so the URL's own setting applies.
        ("development", "?sslmode=disable", None),
    ],
)
def test_connection_options(environment: Environment, query: str, sslmode: str | None) -> None:
    args = connect_args(parse_database_url(f"postgresql://u:p@db.example/x{query}"), environment)

    assert args.get("sslmode") == sslmode
    assert args.get("sslrootcert") == (root_certificates() if sslmode else None)
    assert args["prepare_threshold"] is None


@pytest.mark.parametrize("bundle_exists", [True, False])
def test_root_certificates(bundle_exists: bool, tmp_path: Path) -> None:
    bundle = tmp_path / "ca-certificates.crt"
    if bundle_exists:
        bundle.touch()

    assert root_certificates(bundle) == (str(bundle) if bundle_exists else "system")


@pytest.mark.parametrize(
    "url",
    [
        "leak-canary",
        "mysql://u:leak-canary@db.example/x",
        "postgresql://u:p@db.example:leak-canary/x",
    ],
)
def test_a_bad_url_fails_without_echoing_it(url: str) -> None:
    with pytest.raises(ValueError) as error:
        create_db_engine(url, "production")

    assert "leak-canary" not in str(error.value)
    assert error.value.__suppress_context__ or error.value.__context__ is None


@pytest.mark.parametrize(
    ("value", "expected"),
    [
        (None, None),
        ("", None),
        ("postgresql://u:leak-canary@db.example/x", "postgresql://u:leak-canary@db.example/x"),
    ],
)
def test_database_url_setting(
    value: str | None, expected: str | None, monkeypatch: pytest.MonkeyPatch
) -> None:
    if value is None:
        monkeypatch.delenv("DATABASE_URL", raising=False)
    else:
        monkeypatch.setenv("DATABASE_URL", value)

    settings = load_settings()

    loaded = settings.database_url.get_secret_value() if settings.database_url else None
    assert loaded == expected
    assert "leak-canary" not in repr(settings)


def test_status_with_a_real_database(database_url: str) -> None:
    api = client(database_url, "development")

    body = api.get("/api/v1/status", headers=BEARER).json()

    # Overall it is still degraded, because no image storage is set up here.
    assert body["status"] == "degraded"
    assert body["database"]["status"] == "ok"
    assert body["database"]["latency_ms"] >= 0


def test_models_match_the_scripts(database_url: str) -> None:
    dialect = postgresql.dialect()  # type: ignore[no-untyped-call]
    inspector = inspect(create_engine(parse_database_url(database_url)))

    assert set(inspector.get_table_names()) == {*Base.metadata.tables, "schema_migrations"}
    for name, table in Base.metadata.tables.items():
        scripted = {
            column["name"]: (column["type"].compile(dialect), column["nullable"])
            for column in inspector.get_columns(name)
        }
        modelled = {
            column.name: (column.type.compile(dialect), column.nullable) for column in table.columns
        }
        assert scripted == modelled, name
        primary_key = inspector.get_pk_constraint(name)["constrained_columns"]
        assert primary_key == [column.name for column in table.primary_key], name
        # Postgres backs each unique constraint with an index; those are compared as constraints.
        indexes = {
            index["name"]
            for index in inspector.get_indexes(name)
            if "duplicates_constraint" not in index
        }
        assert indexes == {index.name for index in table.indexes}, name
        unique = {
            tuple(constraint["column_names"])
            for constraint in inspector.get_unique_constraints(name)
        }
        assert unique == {
            tuple(column.name for column in constraint.columns)
            for constraint in table.constraints
            if isinstance(constraint, UniqueConstraint)
        }, name


@pytest.mark.parametrize("script", SCRIPTS, ids=lambda script: script.name)
def test_running_a_script_twice_changes_nothing(script: Path, database_url: str) -> None:
    url = database_url.replace("postgresql+psycopg://", "postgresql://")
    count = "SELECT count(*) FROM schema_migrations"
    with psycopg.connect(url, autocommit=True) as connection:
        before = connection.execute(count).fetchone()
        with pytest.raises((psycopg.errors.IntegrityError, psycopg.errors.DuplicateTable)):
            connection.execute(script.read_bytes())
        connection.execute("ROLLBACK")
        assert connection.execute(count).fetchone() == before
