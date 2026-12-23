"""Tables, matching the scripts in backend/migrations/. The scripts create them."""

from datetime import datetime
from decimal import Decimal
from ipaddress import IPv4Address, IPv6Address
from typing import Any
from uuid import UUID

from sqlalchemy import (
    BigInteger,
    DateTime,
    ForeignKey,
    Identity,
    Index,
    LargeBinary,
    Numeric,
    SmallInteger,
    Text,
    UniqueConstraint,
    Uuid,
    false,
    func,
    text,
)
from sqlalchemy.dialects.postgresql import ARRAY, ENUM, INET, JSONB
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column


class Base(DeclarativeBase):
    pass


class AuthSession(Base):
    __tablename__ = "sessions"

    # SHA-256 of the cookie token.
    token_hash: Mapped[bytes] = mapped_column(LargeBinary, primary_key=True)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    expires_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))


class LoginAttempt(Base):
    __tablename__ = "login_attempts"

    id: Mapped[int] = mapped_column(BigInteger, Identity(always=True), primary_key=True)
    ip: Mapped[IPv4Address | IPv6Address | None] = mapped_column(INET)
    succeeded: Mapped[bool]
    attempted_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now()
    )

    __table_args__ = (Index("login_attempts_recent", attempted_at.desc()),)


# Index names are also how the API tells which rule a failed write broke.
NICKNAME_INDEX = "connections_nickname_live"
ADDRESS_INDEX = "connections_hyperliquid_address_live"


class Connection(Base):
    """One account on one exchange."""

    __tablename__ = "connections"

    id: Mapped[UUID] = mapped_column(Uuid, primary_key=True, server_default=func.gen_random_uuid())
    exchange: Mapped[str] = mapped_column(Text)
    nickname: Mapped[str] = mapped_column(Text)
    # Plain text and returned by the API, so never a place for secrets.
    config: Mapped[dict[str, Any]] = mapped_column(JSONB, server_default=text("'{}'"))
    sync_enabled: Mapped[bool] = mapped_column(server_default=false())
    last_success_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now()
    )
    # Set instead of removing the row, which the connection's trades will point to.
    deleted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))

    __table_args__ = (
        Index(
            NICKNAME_INDEX,
            func.lower(nickname),
            unique=True,
            postgresql_where=deleted_at.is_(None),
        ),
        Index(
            ADDRESS_INDEX,
            text("lower(config->>'address')"),
            unique=True,
            postgresql_where=text("exchange = 'hyperliquid' AND deleted_at IS NULL"),
        ),
    )


# The scripts create these types, so SQLAlchemy never should.
SIDE = ENUM("buy", "sell", name="side", create_type=False)
FILL_KIND = ENUM("trade", "liquidation", "settlement", name="fill_kind", create_type=False)
INGEST_METHOD = ENUM("csv", "auto", "manual", name="ingest_method", create_type=False)
# Money and quantities: exact, never floats.
AMOUNT = Numeric(38, 18)


class Instrument(Base):
    """A market on one exchange, shared by every connection to it."""

    __tablename__ = "instruments"

    id: Mapped[UUID] = mapped_column(Uuid, primary_key=True, server_default=func.gen_random_uuid())
    exchange: Mapped[str] = mapped_column(Text)
    native_key: Mapped[str] = mapped_column(Text)
    contract_type: Mapped[str] = mapped_column(Text)
    base_asset: Mapped[str] = mapped_column(Text)
    settle_asset: Mapped[str] = mapped_column(Text, server_default=text("'USD'"))
    price_decimals: Mapped[int | None] = mapped_column(SmallInteger)

    __table_args__ = (UniqueConstraint("exchange", "native_key"),)


class SyncRun(Base):
    """One import or sync, and what it changed."""

    __tablename__ = "sync_runs"

    id: Mapped[UUID] = mapped_column(Uuid, primary_key=True, server_default=func.gen_random_uuid())
    connection_id: Mapped[UUID] = mapped_column(ForeignKey("connections.id", ondelete="CASCADE"))
    method: Mapped[str] = mapped_column(INGEST_METHOD)
    status: Mapped[str] = mapped_column(Text)
    started_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    heartbeat_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    finished_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    added: Mapped[int] = mapped_column(server_default=text("0"))
    updated: Mapped[int] = mapped_column(server_default=text("0"))
    skipped: Mapped[int] = mapped_column(server_default=text("0"))
    errors: Mapped[list[str]] = mapped_column(JSONB, server_default=text("'[]'"))

    __table_args__ = (
        Index(
            "sync_runs_one_running",
            connection_id,
            unique=True,
            postgresql_where=status == "running",
        ),
        Index("sync_runs_recent", connection_id, started_at.desc()),
    )


class Fill(Base):
    """One execution. `(connection_id, external_id)` is what stops a second copy."""

    __tablename__ = "fills"

    id: Mapped[UUID] = mapped_column(Uuid, primary_key=True, server_default=func.gen_random_uuid())
    connection_id: Mapped[UUID] = mapped_column(ForeignKey("connections.id", ondelete="CASCADE"))
    instrument_id: Mapped[UUID] = mapped_column(ForeignKey("instruments.id"))
    external_id: Mapped[str] = mapped_column(Text)
    external_order_id: Mapped[str | None] = mapped_column(Text)
    side: Mapped[str] = mapped_column(SIDE)
    quantity: Mapped[Decimal] = mapped_column(AMOUNT)
    price: Mapped[Decimal] = mapped_column(AMOUNT)
    fee: Mapped[Decimal | None] = mapped_column(AMOUNT)
    fee_asset: Mapped[str | None] = mapped_column(Text)
    kind: Mapped[str] = mapped_column(FILL_KIND, server_default=text("'trade'"))
    liquidity: Mapped[str | None] = mapped_column(Text)
    executed_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    sequence: Mapped[int | None] = mapped_column(BigInteger)
    reported_realized_pnl: Mapped[Decimal | None] = mapped_column(AMOUNT)
    reported_position_before: Mapped[Decimal | None] = mapped_column(AMOUNT)
    liquidation_trigger_price: Mapped[Decimal | None] = mapped_column(AMOUNT)
    # Where the current values came from, and the run that last wrote them.
    source: Mapped[str] = mapped_column(INGEST_METHOD)
    sync_run_id: Mapped[UUID] = mapped_column(ForeignKey("sync_runs.id"))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now()
    )

    __table_args__ = (
        UniqueConstraint("connection_id", "external_id"),
        Index(
            "fills_build_order",
            connection_id,
            instrument_id,
            executed_at,
            sequence,
            external_id,
        ),
    )


class Trade(Base):
    """One flat-to-flat position, derived from fills. A rebuild may rewrite every column."""

    __tablename__ = "trades"

    id: Mapped[UUID] = mapped_column(Uuid, primary_key=True, server_default=func.gen_random_uuid())
    connection_id: Mapped[UUID] = mapped_column(ForeignKey("connections.id", ondelete="CASCADE"))
    instrument_id: Mapped[UUID] = mapped_column(ForeignKey("instruments.id"))
    direction: Mapped[str] = mapped_column(Text)
    status: Mapped[str] = mapped_column(Text)
    close_reason: Mapped[str | None] = mapped_column(FILL_KIND)
    opened_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    closed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    max_size: Mapped[Decimal] = mapped_column(AMOUNT)
    open_price: Mapped[Decimal] = mapped_column(AMOUNT)
    close_price: Mapped[Decimal | None] = mapped_column(AMOUNT)
    open_value: Mapped[Decimal] = mapped_column(AMOUNT)
    gross_pnl: Mapped[Decimal | None] = mapped_column(AMOUNT)
    # Fees are positive when paid, funding negative when paid.
    fees: Mapped[Decimal | None] = mapped_column(AMOUNT)
    funding: Mapped[Decimal | None] = mapped_column(AMOUNT)
    net_pnl: Mapped[Decimal | None] = mapped_column(AMOUNT)
    exchange_stop_loss: Mapped[Decimal | None] = mapped_column(AMOUNT)
    exchange_take_profit: Mapped[Decimal | None] = mapped_column(AMOUNT)
    estimated_stop_loss: Mapped[Decimal | None] = mapped_column(AMOUNT)
    estimated_take_profit: Mapped[Decimal | None] = mapped_column(AMOUNT)
    margin_used: Mapped[Decimal | None] = mapped_column(AMOUNT)
    equity_at_open: Mapped[Decimal | None] = mapped_column(AMOUNT)
    review_flags: Mapped[list[str]] = mapped_column(ARRAY(Text), server_default=text("'{}'"))
    recalculated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now()
    )

    __table_args__ = (
        Index("trades_closed", closed_at.desc(), postgresql_where=status == "closed"),
        Index("trades_series", connection_id, instrument_id, opened_at),
        Index(
            "trades_one_open",
            connection_id,
            instrument_id,
            unique=True,
            postgresql_where=status == "open",
        ),
    )


class TradeFill(Base):
    """The part of a fill that belongs to a trade. A flipping fill has two."""

    __tablename__ = "trade_fills"

    trade_id: Mapped[UUID] = mapped_column(
        ForeignKey("trades.id", ondelete="CASCADE"), primary_key=True
    )
    fill_id: Mapped[UUID] = mapped_column(
        ForeignKey("fills.id", ondelete="CASCADE"), primary_key=True
    )
    role: Mapped[str] = mapped_column(Text)
    quantity: Mapped[Decimal] = mapped_column(AMOUNT)
    fee: Mapped[Decimal | None] = mapped_column(AMOUNT)

    __table_args__ = (Index("trade_fills_fill", fill_id),)


class CashEvent(Base):
    """Money that moved without a fill, such as funding or a separately reported fee."""

    __tablename__ = "cash_events"

    id: Mapped[UUID] = mapped_column(Uuid, primary_key=True, server_default=func.gen_random_uuid())
    connection_id: Mapped[UUID] = mapped_column(ForeignKey("connections.id", ondelete="CASCADE"))
    instrument_id: Mapped[UUID | None] = mapped_column(ForeignKey("instruments.id"))
    external_id: Mapped[str] = mapped_column(Text)
    kind: Mapped[str] = mapped_column(Text)
    # Negative means paid out.
    amount: Mapped[Decimal] = mapped_column(AMOUNT)
    asset: Mapped[str] = mapped_column(Text)
    funding_rate: Mapped[Decimal | None] = mapped_column(AMOUNT)
    occurred_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    # Set by the trade rebuild, from the time of the event.
    trade_id: Mapped[UUID | None] = mapped_column(ForeignKey("trades.id", ondelete="SET NULL"))
    source: Mapped[str] = mapped_column(INGEST_METHOD)
    sync_run_id: Mapped[UUID] = mapped_column(ForeignKey("sync_runs.id"))
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now()
    )

    __table_args__ = (
        UniqueConstraint("connection_id", "kind", "external_id"),
        Index("cash_events_assign", connection_id, instrument_id, occurred_at),
        Index("cash_events_trade", trade_id),
    )


class TradeJournal(Base):
    """What you wrote about a trade. A rebuild only touches it when it merges trades."""

    __tablename__ = "trade_journal"

    # No cascade on purpose: removing a trade with a journal must fail, not lose text.
    trade_id: Mapped[UUID] = mapped_column(ForeignKey("trades.id"), primary_key=True)
    strategy: Mapped[str | None] = mapped_column(Text)
    mistakes: Mapped[str | None] = mapped_column(Text)
    went_well: Mapped[str | None] = mapped_column(Text)
    notes_md: Mapped[str | None] = mapped_column(Text)
    # Overrides of calculated values. Blank means automatic.
    stop_loss: Mapped[Decimal | None] = mapped_column(AMOUNT)
    take_profit: Mapped[Decimal | None] = mapped_column(AMOUNT)
    net_pnl: Mapped[Decimal | None] = mapped_column(AMOUNT)
    pnl_pct: Mapped[Decimal | None] = mapped_column(AMOUNT)
    return_on_margin_pct: Mapped[Decimal | None] = mapped_column(AMOUNT)
    return_on_equity_pct: Mapped[Decimal | None] = mapped_column(AMOUNT)
    r_multiple: Mapped[Decimal | None] = mapped_column(AMOUNT)
    expected_rr: Mapped[Decimal | None] = mapped_column(AMOUNT)
    force_breakeven: Mapped[bool] = mapped_column(server_default=false())
    # Another trade's journal was folded into this one.
    merged: Mapped[bool] = mapped_column(server_default=false())
    # Raised by every change, so a stale save is refused.
    version: Mapped[int] = mapped_column(server_default=text("1"))
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now()
    )


class Image(Base):
    """A screenshot in storage, shown in a trade's notes."""

    __tablename__ = "images"

    id: Mapped[UUID] = mapped_column(Uuid, primary_key=True, server_default=func.gen_random_uuid())
    trade_id: Mapped[UUID | None] = mapped_column(ForeignKey("trades.id", ondelete="SET NULL"))
    object_key: Mapped[str] = mapped_column(Text)
    content_type: Mapped[str] = mapped_column(Text)
    byte_size: Mapped[int]
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())

    __table_args__ = (UniqueConstraint("object_key"), Index("images_trade", trade_id))


class InstrumentMarketData(Base):
    """The public price source product that draws an instrument's chart, or why none does."""

    __tablename__ = "instrument_market_data"

    instrument_id: Mapped[UUID] = mapped_column(
        ForeignKey("instruments.id", ondelete="CASCADE"), primary_key=True
    )
    provider: Mapped[str] = mapped_column(Text)
    product_id: Mapped[str | None] = mapped_column(Text)
    market_type: Mapped[str | None] = mapped_column(Text)
    # Multiply the source's prices by this to get the instrument's.
    price_multiplier: Mapped[Decimal] = mapped_column(AMOUNT, server_default=text("1"))
    # auto, manual or none. A manual match is never replaced by an automatic one.
    match_source: Mapped[str] = mapped_column(Text)
    reason: Mapped[str | None] = mapped_column(Text)
    verified_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now()
    )
