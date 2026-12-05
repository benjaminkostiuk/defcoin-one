import os
import secrets
from collections.abc import Iterator
from pathlib import Path

import psycopg
import pytest
from psycopg import sql
from sqlalchemy import make_url

SCRIPTS = sorted((Path(__file__).parent.parent / "migrations").glob("*.sql"))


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
