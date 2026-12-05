from argon2 import PasswordHasher
from fastapi.testclient import TestClient
from pydantic import SecretStr

from app.core.auth import token_digest
from app.core.settings import Environment, Settings
from app.main import create_app

PASSWORD = "correct horse battery staple"  # noqa: S105 (test only)
API_KEY = "test-api-key"
ORIGIN = "https://app.example"
# Cheap parameters keep the tests fast. Verifying reads them from the hash.
PASSWORD_HASH = PasswordHasher(time_cost=1, memory_cost=8, parallelism=1).hash(PASSWORD)
BEARER = {"Authorization": f"Bearer {API_KEY}"}


def client(
    database_url: str | None = None,
    environment: Environment | None = None,
    *,
    password_hash: str | None = PASSWORD_HASH,
    api_key: str | None = API_KEY,
) -> TestClient:
    # Only development accepts sslmode=disable, which a local test Postgres needs.
    local_database = database_url is not None and "sslmode=disable" in database_url
    settings = Settings(
        environment=environment or ("development" if local_database else "production"),
        database_url=SecretStr(database_url) if database_url else None,
        app_password_hash=SecretStr(password_hash) if password_hash else None,
        api_key_hash=SecretStr(token_digest(api_key).hex()) if api_key else None,
        allowed_origins=frozenset({ORIGIN}),
    )
    # https, or the client would not send the Secure session cookie back.
    return TestClient(create_app(settings), base_url="https://testserver")
