import os
import secrets
from collections.abc import Iterator
from pathlib import Path

import psycopg
import pytest
from psycopg import sql
from sqlalchemy import Connection, Engine, event, make_url

SCRIPTS = sorted((Path(__file__).parent.parent / "migrations").glob("*.sql"))


@pytest.fixture(autouse=True)
def close_database_connections() -> Iterator[None]:
    """Close what each test opened, however the engine was made.

    Every test app and helper has an engine with its own pool. Left to the garbage collector,
    their connections can pile up past what the server allows.
    """
    engines: set[Engine] = set()

    def remember(connection: Connection) -> None:
        engines.add(connection.engine)

    event.listen(Engine, "engine_connect", remember)
    yield
    event.remove(Engine, "engine_connect", remember)
    for engine in engines:
        engine.dispose()


@pytest.fixture
def database_url() -> Iterator[str]:
    """A Postgres URL whose empty schema has just had every script in migrations/ run."""
    base = os.environ.get("TEST_DATABASE_URL")
    if not base:
        pytest.skip("TEST_DATABASE_URL is not set")
    schema = f"test_{secrets.token_hex(6)}"
    options = f"-csearch_path={schema}"
    with psycopg.connect(base, autocommit=True) as admin:
        admin.execute(sql.SQL("CREATE SCHEMA {}").format(sql.Identifier(schema)))
        try:
            with psycopg.connect(base, autocommit=True, options=options) as connection:
                for script in SCRIPTS:
                    connection.execute(script.read_bytes())
            url = make_url(base).update_query_dict({"options": options})
            yield url.render_as_string(hide_password=False)
        finally:
            admin.execute(sql.SQL("DROP SCHEMA {} CASCADE").format(sql.Identifier(schema)))
