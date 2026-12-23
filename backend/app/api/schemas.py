from datetime import UTC, date, datetime
from decimal import Decimal
from typing import Annotated, Any, Literal
from uuid import UUID

from pydantic import (
    AfterValidator,
    BaseModel,
    ConfigDict,
    Field,
    PlainSerializer,
    SecretStr,
    StrictBool,
    StringConstraints,
    WithJsonSchema,
    field_validator,
)

from app.core.auth import AuthMethod
from app.core.numbers import plain_decimal
from app.core.settings import Environment
from app.exchanges.base import (
    NO_CONTROL_CHARACTERS,
    Capabilities,
    ExactDecimal,
    FillKind,
    NormalizedFill,
    Side,
    above_zero,
    not_negative,
)
from app.marketdata.base import Interval, MarketType
from app.trades.types import CashKind, Direction, Role

# The database answers in its session's time zone; the API always speaks UTC (N-1).
UtcDatetime = Annotated[datetime, AfterValidator(lambda value: value.astimezone(UTC))]

# A stored amount, sent as a string.
Amount = Annotated[
    Decimal,
    PlainSerializer(plain_decimal, return_type=str),
    WithJsonSchema({"type": "string"}),
]

Nickname = Annotated[
    str,
    StringConstraints(
        strip_whitespace=True, min_length=1, max_length=64, pattern=NO_CONTROL_CHARACTERS
    ),
]


class LoginRequest(BaseModel):
    password: SecretStr = Field(min_length=1, max_length=1024)


class SessionResponse(BaseModel):
    method: AuthMethod
    # None for the API key, which does not expire.
    expires_at: datetime | None


class HealthResponse(BaseModel):
    status: Literal["ok"]


class DatabaseStatus(BaseModel):
    status: Literal["ok", "error", "not_configured"]
    latency_ms: float | None = None


class ImageStorageStatus(BaseModel):
    status: Literal["ok", "error", "not_configured"]
    latency_ms: float | None = None


class StatusResponse(BaseModel):
    # "degraded" when any check below is not "ok".
    status: Literal["ok", "degraded"]
    environment: Environment
    uptime_seconds: int
    database: DatabaseStatus
    image_storage: ImageStorageStatus


def not_nullable(schema: dict[str, Any]) -> None:
    """Publish an optional field as one that may be left out but not set to null.

    Only the schema changes. Narrowing the type itself would rename the field in errors.
    """
    (value,) = [option for option in schema.pop("anyOf") if option != {"type": "null"}]
    schema.update(value)
    del schema["default"]


class ConfigField(BaseModel):
    """One setting of an exchange, enough to build its form input."""

    name: str
    label: str
    type: Literal["boolean", "string"]
    required: bool
    default: bool | str | None
    # Help to show with the input.
    description: str | None
    # A regular expression the text must match. The browser uses it to skip a request that
    # cannot succeed, and the server still decides.
    pattern: str | None


class ExchangeResponse(BaseModel):
    key: str
    name: str
    capabilities: Capabilities
    config_fields: list[ConfigField]
    # Whether `POST /connections/test` can check this exchange's settings with the exchange.
    can_test: bool


class ExchangeList(BaseModel):
    items: list[ExchangeResponse]


class ConnectionCreate(BaseModel):
    # Anything unexpected, such as credentials, is refused rather than silently dropped.
    model_config = ConfigDict(extra="forbid")

    exchange: str
    nickname: Nickname
    # Checked against the exchange's own model.
    config: dict[str, Any] = Field(default_factory=dict)


class ConnectionTest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    exchange: str
    config: dict[str, Any] = Field(default_factory=dict)


class ConnectionTestResult(BaseModel):
    ok: bool


class ConnectionUpdate(BaseModel):
    """Leave a field out to keep it. `config` replaces the whole object."""

    model_config = ConfigDict(extra="forbid")

    nickname: Nickname | None = Field(default=None, json_schema_extra=not_nullable)
    config: dict[str, Any] | None = Field(default=None, json_schema_extra=not_nullable)
    sync_enabled: StrictBool | None = Field(default=None, json_schema_extra=not_nullable)

    # Runs only for fields that were sent, so a default of None still means "keep".
    @field_validator("nickname", "config", "sync_enabled", mode="before")
    @classmethod
    def refuse_null(cls, value: object) -> object:
        if value is None:
            raise ValueError("Leave the field out instead of sending null")
        return value


class ConnectionResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: UUID
    exchange: str
    nickname: str
    config: dict[str, Any]
    sync_enabled: bool
    last_success_at: UtcDatetime | None
    created_at: UtcDatetime


class ConnectionList(BaseModel):
    items: list[ConnectionResponse]


class ParsedItem(BaseModel):
    """One CSV row. Only rows with a `fill` can be imported."""

    line: int
    status: Literal["new", "duplicate", "changed", "skipped", "invalid"]
    fill: NormalizedFill | None
    # Why a row was skipped or is invalid.
    message: str | None


class ParseCounts(BaseModel):
    new: int
    duplicate: int
    changed: int
    skipped: int
    invalid: int


class ParseResponse(BaseModel):
    # In file order.
    items: list[ParsedItem]
    counts: ParseCounts
    warnings: list[str]


class ImportRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")

    fills: list[NormalizedFill] = Field(min_length=1, max_length=10_000)


class ImportResponse(BaseModel):
    run_id: UUID
    added: int
    updated: int
    # Already stored unchanged, or repeated in the request.
    skipped: int


class SyncRunResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: UUID
    connection_id: UUID
    method: Literal["csv", "auto", "manual"]
    status: Literal["running", "succeeded", "failed"]
    started_at: UtcDatetime
    finished_at: UtcDatetime | None
    added: int
    updated: int
    skipped: int
    errors: list[str]


class SyncRunList(BaseModel):
    items: list[SyncRunResponse]


class InstrumentResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: UUID
    exchange: str
    native_key: str
    contract_type: str
    base_asset: str
    settle_asset: str
    price_decimals: int | None


class InstrumentList(BaseModel):
    items: list[InstrumentResponse]


class FillResponse(BaseModel):
    id: UUID
    connection_id: UUID
    instrument: InstrumentResponse
    external_id: str
    external_order_id: str | None
    side: Side
    kind: FillKind
    quantity: Amount
    price: Amount
    # Positive means paid. Null means unknown.
    fee: Amount | None
    fee_asset: str | None
    liquidity: Literal["maker", "taker"] | None
    executed_at: UtcDatetime
    sequence: int | None
    reported_realized_pnl: Amount | None
    reported_position_before: Amount | None
    liquidation_trigger_price: Amount | None
    source: Literal["csv", "auto", "manual"]
    sync_run_id: UUID
    created_at: UtcDatetime
    updated_at: UtcDatetime


class FillList(BaseModel):
    items: list[FillResponse]
    # Matching the filters, across every page.
    total: int
    page: int
    page_size: int


class CashEventResponse(BaseModel):
    id: UUID
    connection_id: UUID
    instrument: InstrumentResponse | None
    external_id: str
    kind: CashKind
    # Negative means paid out.
    amount: Amount
    asset: str
    funding_rate: Amount | None
    occurred_at: UtcDatetime
    trade_id: UUID | None
    source: Literal["csv", "auto", "manual"]
    sync_run_id: UUID
    created_at: UtcDatetime
    updated_at: UtcDatetime


class CashEventList(BaseModel):
    items: list[CashEventResponse]
    total: int
    page: int
    page_size: int


TradeStatus = Literal["open", "closed"]
Outcome = Literal["win", "loss", "breakeven"]
# Where a stop loss or take profit came from, and where any other overridable value did.
LevelSource = Literal["manual", "exchange", "estimated"]
ValueSource = Literal["manual", "computed"]


class TradeConnection(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: UUID
    nickname: str
    # Trades kept from a deleted connection are still listed.
    deleted: bool


class TradeSources(BaseModel):
    """Null where the value itself is blank."""

    stop_loss: LevelSource | None
    take_profit: LevelSource | None
    net_pnl: ValueSource | None
    pnl_pct: ValueSource | None
    return_on_margin_pct: ValueSource | None
    return_on_equity_pct: ValueSource | None
    r_multiple: ValueSource | None
    expected_rr: ValueSource | None


class TradeBase(BaseModel):
    """A trade with your overrides applied. A missing value is null, never zero."""

    id: UUID
    connection: TradeConnection
    instrument: InstrumentResponse
    direction: Direction
    status: TradeStatus
    close_reason: FillKind | None
    opened_at: UtcDatetime
    closed_at: UtcDatetime | None
    duration_seconds: int | None
    # The largest position held.
    size: Amount
    open_price: Amount
    close_price: Amount | None
    # The instrument's price precision, or the most places among this trade's fill prices.
    price_decimals: int
    stop_loss: Amount | None
    take_profit: Amount | None
    # What was at risk between the entry and the stop loss.
    initial_risk: Amount | None
    gross_pnl: Amount | None
    # Positive means paid.
    fees: Amount | None
    # Negative means paid.
    funding: Amount | None
    net_pnl: Amount | None
    pnl_pct: Amount | None
    return_on_margin_pct: Amount | None
    return_on_equity_pct: Amount | None
    r_multiple: Amount | None
    expected_rr: Amount | None
    outcome: Outcome | None
    sources: TradeSources
    review_flags: list[str]
    strategy: str | None
    mistakes: str | None
    went_well: str | None
    # What a save of this trade's journal must send back. 0 until the first save.
    journal_version: int
    # Whether the outcome was set to break-even by hand.
    force_breakeven: bool


class TradeRow(TradeBase):
    # The start of the notes, without images.
    notes_preview: str | None


class TradeList(BaseModel):
    items: list[TradeRow]
    # Matching the filters, across every page.
    total: int
    page: int
    page_size: int


class TradeSummary(BaseModel):
    """Totals over every closed trade that matches the filters."""

    count: int
    net_pnl: Amount | None
    wins: int
    losses: int
    breakevens: int
    # Wins out of wins and losses.
    win_rate_pct: Amount | None
    total_r: Amount | None
    # Trades that `total_r` leaves out.
    missing_r: int


class JournalResponse(BaseModel):
    """What you wrote and overrode. Overrides are null where the value is automatic."""

    model_config = ConfigDict(from_attributes=True)

    # 0 until the first save. Send it back to save.
    version: int
    updated_at: UtcDatetime | None
    strategy: str | None
    mistakes: str | None
    went_well: str | None
    notes_md: str | None
    stop_loss: Amount | None
    take_profit: Amount | None
    net_pnl: Amount | None
    pnl_pct: Amount | None
    return_on_margin_pct: Amount | None
    return_on_equity_pct: Amount | None
    r_multiple: Amount | None
    expected_rr: Amount | None
    force_breakeven: bool


class TradeFillResponse(BaseModel):
    id: UUID
    external_id: str
    executed_at: UtcDatetime
    side: Side
    role: Role
    kind: FillKind
    price: Amount
    # The part that belongs to this trade. A fill that flipped the position was split.
    quantity: Amount
    fill_quantity: Amount
    fee: Amount | None


class ImageResponse(BaseModel):
    id: UUID
    # What the notes store. It needs a login, and redirects to the file.
    url: str
    content_type: str
    byte_size: int
    created_at: UtcDatetime


class TradeDetail(TradeBase):
    open_value: Amount
    margin_used: Amount | None
    equity_at_open: Amount | None
    # The take profit your expected RR implies, when there is a stop loss but no take profit.
    take_profit_from_rr: Amount | None
    journal: JournalResponse
    # Oldest first.
    fills: list[TradeFillResponse]
    cash_events: list[CashEventResponse]
    images: list[ImageResponse]


# Line breaks and tabs are fine; the other control characters are not.
MULTILINE = r"^[^\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f]*$"
StrategyText = Annotated[
    str,
    StringConstraints(strip_whitespace=True, max_length=200, pattern=NO_CONTROL_CHARACTERS),
]
ShortNote = Annotated[str, StringConstraints(max_length=10_000, pattern=MULTILINE)]
LongNote = Annotated[str, StringConstraints(max_length=100_000, pattern=MULTILINE)]
PositiveDecimal = Annotated[ExactDecimal, AfterValidator(above_zero)]
NonNegativeDecimal = Annotated[ExactDecimal, AfterValidator(not_negative)]


class JournalUpdate(BaseModel):
    """Leave a field out to keep it. Send null to clear text or go back to automatic."""

    model_config = ConfigDict(extra="forbid")

    # The version this edit was made on.
    version: Annotated[int, Field(strict=True, ge=0)]
    strategy: StrategyText | None = None
    mistakes: ShortNote | None = None
    went_well: ShortNote | None = None
    notes_md: LongNote | None = None
    stop_loss: PositiveDecimal | None = None
    take_profit: PositiveDecimal | None = None
    # These five describe a result, so only a closed trade takes them.
    net_pnl: ExactDecimal | None = None
    pnl_pct: ExactDecimal | None = None
    return_on_margin_pct: ExactDecimal | None = None
    return_on_equity_pct: ExactDecimal | None = None
    r_multiple: ExactDecimal | None = None
    expected_rr: NonNegativeDecimal | None = None
    force_breakeven: StrictBool | None = None
    # True clears the merged_journals flag.
    merged_journals_reviewed: StrictBool = False


class StrategyList(BaseModel):
    items: list[str]


class Totals(BaseModel):
    trades: int
    net_pnl: Amount | None
    r: Amount | None
    wins: int
    losses: int
    breakevens: int
    # Trades that `r` leaves out.
    missing_r: int


class CalendarDay(Totals):
    # The ET day the trades closed on.
    date: date
    # How the day reads in $ and in R. Break-even when the shown total is exactly zero, or when
    # every trade has R and the day's R is within the break-even band. Blank without a total.
    net_pnl_outcome: Outcome | None
    r_outcome: Outcome | None


class CalendarMonth(BaseModel):
    # YYYY-MM
    month: str
    totals: Totals
    # Only days with a closed trade.
    days: list[CalendarDay]


class CalendarResponse(BaseModel):
    months: list[CalendarMonth]


PortfolioRange = Literal["7d", "30d", "6m", "ytd", "1y", "5y"]


class PortfolioPoint(BaseModel):
    # An ET day.
    date: date
    # What the trades closed that day made, net of fees and funding.
    net_pnl: Amount
    # The running total through the end of that day, from the first trade ever.
    cumulative_pnl: Amount


class PortfolioPnl(BaseModel):
    range: PortfolioRange
    # The window, both ET days included. It ends today.
    from_date: date
    to_date: date
    # The total of every trade closed before the window.
    starting_pnl: Amount
    # The total at the end of the window.
    ending_pnl: Amount
    # `ending_pnl` less `starting_pnl`: what the window made.
    change_pnl: Amount
    # Closed trades in the window that have a net PnL.
    trades: int
    # One for every day of the window, trades or not.
    points: list[PortfolioPoint]


MatchSource = Literal["auto", "manual", "none"]


class MarketMatch(BaseModel):
    """Which public price source product an answer comes from, so a chart can say so."""

    # False when no product matches the instrument. `reason` then says why.
    supported: bool
    reason: str | None
    source: str | None
    product_id: str | None
    market_type: MarketType | None
    match_source: MatchSource


class CandleResponse(BaseModel):
    # When the candle starts.
    time: UtcDatetime
    open: Amount
    high: Amount
    low: Amount
    close: Amount
    # Coins for spot, contracts for a perpetual.
    volume: Amount


class CandleSeries(MarketMatch):
    interval: Interval
    available_intervals: list[Interval]
    # Decimal places the source quotes prices to.
    price_decimals: int | None
    # Oldest first. Quiet periods have no candle.
    candles: list[CandleResponse]


class PriceResponse(MarketMatch):
    price: Amount | None
    bid: Amount | None
    ask: Amount | None
    # When the price was last traded at.
    time: UtcDatetime | None


class UnrealizedPnl(MarketMatch):
    """An open trade priced at the public source's last trade. Fees and funding are left out."""

    trade_id: UUID
    # What is still open.
    quantity: Amount | None
    price: Amount | None
    price_time: UtcDatetime | None
    # Blank when the trade can't be priced; `reason` then says why.
    unrealized_pnl: Amount | None


class UnrealizedPnlList(BaseModel):
    items: list[UnrealizedPnl]
