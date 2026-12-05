import logging
import time
from pathlib import Path

from sqlalchemy import Engine, create_engine, make_url, text
from sqlalchemy.engine import URL
from sqlalchemy.exc import ArgumentError, DBAPIError, SQLAlchemyError
from sqlalchemy.orm import Session, sessionmaker

from app.core.settings import Environment

logger = logging.getLogger(__name__)

CONNECT_TIMEOUT_SECONDS = 5
OS_CA_BUNDLE = Path("/etc/ssl/certs/ca-certificates.crt")


def root_certificates(bundle: Path = OS_CA_BUNDLE) -> str:
    """The sslrootcert value that trusts the operating system's certificate authorities."""
    # The OpenSSL inside psycopg-binary doesn't look where Debian and Ubuntu keep their
    # certificates, so "system" fails to verify there. Name the file when it exists.
    return str(bundle) if bundle.is_file() else "system"


def parse_database_url(raw: str) -> URL:
    """Parse a postgresql:// URL and select the psycopg 3 driver."""
    # Parser errors can quote the input, password included, so none of them are chained.
    try:
        url = make_url(raw)
    except ArgumentError, ValueError:
        raise ValueError("DATABASE_URL is not a valid database URL") from None
    if url.drivername not in {"postgres", "postgresql", "postgresql+psycopg"}:
        raise ValueError("DATABASE_URL must start with postgresql://")
    return url.set(drivername="postgresql+psycopg")


def connect_args(url: URL, environment: Environment) -> dict[str, object]:
    args: dict[str, object] = {
        "connect_timeout": CONNECT_TIMEOUT_SECONDS,
        # PgBouncer in transaction mode can't keep server-side prepared statements.
        "prepare_threshold": None,
    }
    # Always verify the server certificate, overriding the URL's TLS settings. The one
    # exception is sslmode=disable in development, for a local Postgres without TLS.
    if environment == "production" or url.query.get("sslmode") != "disable":
        args["sslmode"] = "verify-full"
        args["sslrootcert"] = root_certificates()
    return args


def create_db_engine(raw_url: str, environment: Environment) -> Engine:
    """Build the connection pool. Nothing connects until the first query."""
    url = parse_database_url(raw_url)
    return create_engine(
        url,
        connect_args=connect_args(url, environment),
        pool_size=5,
        max_overflow=0,
        pool_timeout=CONNECT_TIMEOUT_SECONDS,
        pool_pre_ping=True,
        pool_recycle=300,
        hide_parameters=True,
    )


class DatabaseNotConfigured(Exception):
    pass


def create_session_factory(engine: Engine) -> sessionmaker[Session]:
    return sessionmaker(engine, expire_on_commit=False)


def database_session(factory: sessionmaker[Session] | None) -> Session:
    """A new session for one request. Use it as a context manager, which closes it."""
    if factory is None:
        raise DatabaseNotConfigured
    return factory()


def ping_database(engine: Engine) -> float | None:
    """Run a trivial query. Return its round trip in milliseconds, or None if it failed."""
    started = time.perf_counter()
    try:
        with engine.connect() as connection:
            connection.execute(text("SELECT 1"))
    except SQLAlchemyError as error:
        # The driver's message says why (DNS, TLS, login) and goes to the server log only.
        reason = error.orig if isinstance(error, DBAPIError) else error
        logger.warning("Database check failed: %s: %s", type(reason).__name__, reason)
        return None
    return (time.perf_counter() - started) * 1000
