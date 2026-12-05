import json
import logging
from datetime import UTC, datetime, timedelta
from ipaddress import ip_address

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine, func, select, update
from sqlalchemy.orm import Session

from app.db.models import AuthSession, LoginAttempt
from app.db.session import parse_database_url
from tests.helpers import API_KEY, BEARER, ORIGIN, PASSWORD, client

LOGIN = "/api/v1/auth/login"
LOGOUT = "/api/v1/auth/logout"
SESSION = "/api/v1/auth/session"
STATUS = "/api/v1/status"
PUBLIC = {("POST", LOGIN), ("GET", "/api/v1/healthz")}
UNREACHABLE = "postgresql://someuser:leak-canary@127.0.0.1:1/postgres"


def db(database_url: str) -> Session:
    return Session(create_engine(parse_database_url(database_url)))


def log_in(
    api: TestClient,
    password: str = PASSWORD,
    origin: str | None = ORIGIN,
    ip: str | None = None,
) -> int:
    headers = {"Origin": origin} if origin else {}
    if ip:
        headers["X-Forwarded-For"] = ip
    response = api.post(LOGIN, json={"password": password}, headers=headers)
    status_code: int = response.status_code
    return status_code


def test_every_other_route_requires_credentials() -> None:
    api = client()
    paths = api.app.openapi()["paths"]  # type: ignore[attr-defined]
    routes = {(method.upper(), path) for path, item in paths.items() for method in item}

    assert PUBLIC < routes
    for method, path in routes - PUBLIC:
        response = api.request(method, path)
        assert response.status_code == 401, (method, path)
        assert response.json()["error"]["code"] == "unauthenticated"


def test_login_session_and_logout(database_url: str) -> None:
    api = client(database_url)

    response = api.post(LOGIN, json={"password": PASSWORD}, headers={"Origin": ORIGIN})
    assert response.status_code == 200
    assert response.json()["method"] == "session"
    cookie = response.headers["set-cookie"]
    for attribute in ("HttpOnly", "Secure", "SameSite=lax", "Path=/", "Max-Age=2592000"):
        assert attribute in cookie
    assert "Domain" not in cookie
    token = api.cookies["defcoin_session"]
    assert token not in response.text
    expires_at = datetime.fromisoformat(response.json()["expires_at"])
    assert timedelta(days=29) < expires_at - datetime.now(UTC) <= timedelta(days=30)

    assert api.get(SESSION).json()["method"] == "session"
    assert api.get(STATUS).json()["database"]["status"] == "ok"

    assert api.post(LOGOUT, headers={"Origin": ORIGIN}).status_code == 204
    assert "defcoin_session" not in api.cookies
    # The token is dead on the server too, not just dropped by the browser.
    api.cookies.set("defcoin_session", token)
    assert api.get(SESSION).status_code == 401


def test_only_the_token_digest_is_stored(database_url: str) -> None:
    api = client(database_url)
    log_in(api)

    with db(database_url) as session:
        stored = session.scalars(select(AuthSession.token_hash)).one()

    assert len(stored) == 32
    assert api.cookies["defcoin_session"].encode() != stored


def test_logging_in_again_replaces_the_session(database_url: str) -> None:
    api = client(database_url)
    log_in(api)
    log_in(api)

    with db(database_url) as session:
        assert session.scalar(select(func.count()).select_from(AuthSession)) == 1


def test_an_expired_session_is_refused_and_cleaned_up(database_url: str) -> None:
    api = client(database_url)
    log_in(api)
    with db(database_url) as session, session.begin():
        session.execute(update(AuthSession).values(expires_at=func.now() - timedelta(seconds=1)))

    assert api.get(SESSION).status_code == 401

    log_in(client(database_url))
    with db(database_url) as session:
        assert session.scalar(select(func.count()).select_from(AuthSession)) == 1


@pytest.mark.parametrize(
    ("headers", "cookie", "status_code"),
    [
        (BEARER, None, 200),
        ({"Authorization": f"bearer {API_KEY}"}, None, 200),
        ({"Authorization": "Bearer wrong"}, None, 401),
        ({"Authorization": "Bearer "}, None, 401),
        ({"Authorization": f"Basic {API_KEY}"}, None, 401),
        ({}, "not-a-session", 401),
        ({}, None, 401),
    ],
)
def test_credentials(
    headers: dict[str, str], cookie: str | None, status_code: int, database_url: str
) -> None:
    api = client(database_url)
    if cookie:
        api.cookies.set("defcoin_session", cookie)

    response = api.get(SESSION, headers=headers)

    assert response.status_code == status_code
    if status_code == 200:
        assert response.json() == {"method": "api_key", "expires_at": None}


def test_a_bad_key_does_not_fall_back_to_a_good_cookie(database_url: str) -> None:
    api = client(database_url)
    log_in(api)

    assert api.get(SESSION, headers={"Authorization": "Bearer wrong"}).status_code == 401
    assert api.get(SESSION).status_code == 200


def test_key_access_can_be_turned_off() -> None:
    assert client(api_key=None).get(SESSION, headers=BEARER).status_code == 401


@pytest.mark.parametrize(
    ("headers", "status_code"),
    [
        ({"Origin": ORIGIN}, 204),
        ({}, 403),
        ({"Origin": "https://evil.example"}, 403),
        ({"Origin": "null"}, 403),
        (BEARER, 204),
    ],
)
def test_origin_on_writes(headers: dict[str, str], status_code: int, database_url: str) -> None:
    api = client(database_url)
    log_in(api)

    assert api.post(LOGOUT, headers=headers).status_code == status_code
    # A refused logout, or one sent with the API key, leaves the stored session alone.
    with db(database_url) as session:
        remaining = session.scalar(select(func.count()).select_from(AuthSession))
    assert remaining == (0 if headers == {"Origin": ORIGIN} else 1)


@pytest.mark.parametrize("origin", [None, "https://evil.example", "null", f"{ORIGIN}.evil"])
def test_login_refuses_other_origins(origin: str | None, database_url: str) -> None:
    api = client(database_url)

    assert log_in(api, origin=origin) == 403
    with db(database_url) as session:
        assert session.scalar(select(func.count()).select_from(LoginAttempt)) == 0


@pytest.mark.parametrize(
    ("password", "status_code"),
    [("wrong", 401), (PASSWORD + " ", 401), ("\ud800", 401), (PASSWORD, 200)],
)
def test_passwords(password: str, status_code: int, database_url: str) -> None:
    api = client(database_url)
    # Sent as raw JSON so the lone surrogate reaches the server as an escape.
    body = json.dumps({"password": password})
    response = api.post(
        LOGIN, content=body, headers={"Origin": ORIGIN, "Content-Type": "application/json"}
    )

    assert response.status_code == status_code
    assert ("set-cookie" in response.headers) is (status_code == 200)


# Each row is (address, succeeded, minutes ago, how many).
@pytest.mark.parametrize(
    ("history", "status_code"),
    [
        ([("203.0.113.1", False, 1, 4)], 200),
        ([("203.0.113.1", False, 1, 5)], 429),
        ([("203.0.113.1", False, 16, 5)], 200),
        ([("203.0.113.1", True, 1, 30)], 200),
        ([("203.0.113.2", False, 1, 19)], 200),
        ([("203.0.113.2", False, 1, 20)], 429),
        ([("203.0.113.2", False, 16, 20)], 200),
    ],
)
def test_rate_limits(
    history: list[tuple[str, bool, int, int]], status_code: int, database_url: str
) -> None:
    with db(database_url) as session, session.begin():
        for address, succeeded, minutes_ago, count in history:
            session.add_all(
                LoginAttempt(
                    ip=ip_address(address),
                    succeeded=succeeded,
                    attempted_at=datetime.now(UTC) - timedelta(minutes=minutes_ago),
                )
                for _ in range(count)
            )

    assert log_in(client(database_url), ip="203.0.113.1") == status_code


def test_a_lockout_reports_its_end_and_is_not_extended(database_url: str) -> None:
    api = client(database_url)
    assert [log_in(api, "wrong") for _ in range(5)] == [401] * 5

    response = api.post(LOGIN, json={"password": PASSWORD}, headers={"Origin": ORIGIN})

    assert response.status_code == 429
    assert 0 < int(response.headers["retry-after"]) <= 15 * 60
    assert response.json()["error"]["code"] == "too_many_attempts"
    with db(database_url) as session:
        assert session.scalar(select(func.count()).select_from(LoginAttempt)) == 5


@pytest.mark.parametrize(
    ("forwarded", "stored"),
    [
        ("203.0.113.9", "203.0.113.9"),
        ("203.0.113.9, 10.0.0.1", "203.0.113.9"),
        ("2001:db8::1", "2001:db8::1"),
        ("fe80::1%eth0", None),
        ("not an address", None),
        (None, None),
    ],
)
def test_the_recorded_address(forwarded: str | None, stored: str | None, database_url: str) -> None:
    log_in(client(database_url), ip=forwarded)

    with db(database_url) as session:
        recorded = session.scalars(select(LoginAttempt.ip)).one()

    assert recorded == (ip_address(stored) if stored else None)


@pytest.mark.parametrize(
    "body",
    [
        '{"password": "' + "leak-canary" * 200 + '"}',
        '{"password": ["leak-canary"]}',
        '{"passwrd": "leak-canary"}',
        '{"password": "leak-canary"',
        '"leak-canary"',
        "",
    ],
)
def test_invalid_input_is_not_echoed(body: str) -> None:
    response = client().post(
        LOGIN, content=body, headers={"Origin": ORIGIN, "Content-Type": "application/json"}
    )

    assert response.status_code == 422
    assert response.json()["error"]["code"] == "invalid_request"
    assert "leak-canary" not in response.text


def test_secrets_stay_out_of_logs(database_url: str, caplog: pytest.LogCaptureFixture) -> None:
    caplog.set_level(logging.DEBUG)
    api = client(database_url)
    log_in(api, "leak-canary")
    log_in(api)
    token = api.cookies["defcoin_session"]
    api.get(SESSION)
    api.get(SESSION, headers=BEARER)
    client(UNREACHABLE).get(SESSION, headers={"Cookie": f"defcoin_session={token}"})

    for secret in ("leak-canary", PASSWORD, API_KEY, token):
        assert secret not in caplog.text


@pytest.mark.parametrize(
    ("database_url", "password_hash_set", "code"),
    [
        (None, False, "login_not_configured"),
        (None, True, "database_unavailable"),
        (UNREACHABLE, True, "database_unavailable"),
    ],
)
def test_login_when_it_cannot_work(
    database_url: str | None, password_hash_set: bool, code: str
) -> None:
    api = client(database_url) if password_hash_set else client(database_url, password_hash=None)

    response = api.post(LOGIN, json={"password": PASSWORD}, headers={"Origin": ORIGIN})

    assert response.status_code == 503
    assert response.json()["error"]["code"] == code
    assert "leak-canary" not in response.text


@pytest.mark.parametrize("database_url", [None, UNREACHABLE])
def test_without_a_database_only_the_key_works(database_url: str | None) -> None:
    api = client(database_url)

    assert api.get(SESSION, headers=BEARER).status_code == 200
    response = api.get(SESSION, headers={"Cookie": "defcoin_session=anything"})
    assert response.status_code == 503
    assert response.json()["error"]["code"] == "database_unavailable"


@pytest.mark.parametrize(
    ("path", "headers"), [(SESSION, BEARER), (SESSION, {}), ("/api/v1/healthz", {})]
)
def test_api_responses_are_not_cached(path: str, headers: dict[str, str]) -> None:
    assert client().get(path, headers=headers).headers["cache-control"] == "no-store"


@pytest.mark.parametrize(
    ("method", "path", "status_code", "code"),
    [("GET", "/", 404, "not_found"), ("PUT", LOGIN, 405, "method_not_allowed")],
)
def test_framework_errors_use_the_same_shape(
    method: str, path: str, status_code: int, code: str
) -> None:
    response = client().request(method, path)

    assert response.status_code == status_code
    assert response.json()["error"]["code"] == code
