from datetime import UTC, datetime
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
    FillKind,
    NormalizedFill,
    Side,
)
from app.trades.types import CashKind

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


class StatusResponse(BaseModel):
    # "degraded" when any check below is not "ok".
    status: Literal["ok", "degraded"]
    environment: Environment
    uptime_seconds: int
    database: DatabaseStatus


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


class ExchangeResponse(BaseModel):
    key: str
    name: str
    capabilities: Capabilities
    config_fields: list[ConfigField]


class ExchangeList(BaseModel):
    items: list[ExchangeResponse]


class ConnectionCreate(BaseModel):
    # Anything unexpected, such as credentials, is refused rather than silently dropped.
    model_config = ConfigDict(extra="forbid")

    exchange: str
    nickname: Nickname
    # Checked against the exchange's own model.
    config: dict[str, Any] = Field(default_factory=dict)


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
