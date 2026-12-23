from collections.abc import Mapping
from dataclasses import dataclass
from datetime import UTC, datetime
from decimal import Decimal
from typing import Annotated, Any, Literal, Protocol, runtime_checkable

from pydantic import (
    AfterValidator,
    BaseModel,
    BeforeValidator,
    ConfigDict,
    PlainSerializer,
    StringConstraints,
    WithJsonSchema,
)

# Postgres rejects NUL, and the other control characters cannot be seen.
NO_CONTROL_CHARACTERS = r"^[^\x00-\x1f\x7f-\x9f]*$"

# What numeric(38,18) holds without rounding: 20 digits before the point, 18 after.
INTEGER_DIGITS = 20
DECIMAL_PLACES = 18


def only_text(value: object) -> object:
    # A JSON number has already been through a float by the time it arrives.
    if not isinstance(value, str | Decimal):
        raise ValueError("Write the number as a string")
    return value


def fits_the_column(value: Decimal) -> Decimal:
    if not value:
        return Decimal(0)
    if value.adjusted() >= INTEGER_DIGITS:
        raise ValueError("The number is too large")
    _, digits, exponent = value.as_tuple()
    assert isinstance(exponent, int)  # noqa: S101 (NaN and infinity are already refused)
    trailing_zeros = len(digits) - len("".join(map(str, digits)).rstrip("0"))
    if -(exponent + trailing_zeros) > DECIMAL_PLACES:
        raise ValueError(f"At most {DECIMAL_PLACES} decimal places")
    return value


def above_zero(value: Decimal) -> Decimal:
    if value <= 0:
        raise ValueError("Must be greater than zero")
    return value


def not_negative(value: Decimal) -> Decimal:
    if value < 0:
        raise ValueError("Must not be negative")
    return value


def zoned_time(value: object) -> datetime:
    # The messages never quote the input, which the parser's own errors would.
    if isinstance(value, str):
        try:
            value = datetime.fromisoformat(value)
        except ValueError:
            raise ValueError("Not an ISO 8601 date and time") from None
    if not isinstance(value, datetime):
        raise ValueError("Not an ISO 8601 date and time")
    if value.utcoffset() is None:
        raise ValueError("The time has no time zone")
    try:
        return value.astimezone(UTC)
    except OverflowError:
        raise ValueError("The date is out of range") from None


# A decimal that travels as a string in both directions, never in exponent notation.
ExactDecimal = Annotated[
    Decimal,
    BeforeValidator(only_text),
    AfterValidator(fits_the_column),
    PlainSerializer(lambda value: format(value, "f"), return_type=str, when_used="json"),
    WithJsonSchema({"type": "string"}),
]
ZonedTime = Annotated[
    datetime, BeforeValidator(zoned_time), WithJsonSchema({"type": "string", "format": "date-time"})
]
Label = Annotated[
    str, StringConstraints(min_length=1, max_length=200, pattern=NO_CONTROL_CHARACTERS)
]

Side = Literal["buy", "sell"]
FillKind = Literal["trade", "liquidation", "settlement"]


class NormalizedInstrument(BaseModel):
    model_config = ConfigDict(extra="forbid", frozen=True)

    native_key: Label
    contract_type: Label
    base_asset: Label
    settle_asset: Label


class NormalizedFill(BaseModel):
    """One execution, in the same shape for every exchange and every way of collecting it."""

    model_config = ConfigDict(extra="forbid", frozen=True)

    # No field has a default, so the API has one schema for sending and receiving it.
    external_id: Label
    instrument: NormalizedInstrument
    side: Side
    kind: FillKind
    quantity: Annotated[ExactDecimal, AfterValidator(above_zero)]
    price: Annotated[ExactDecimal, AfterValidator(not_negative)]
    # Positive means paid. Null means unknown, which is not the same as zero.
    fee: ExactDecimal | None
    liquidation_trigger_price: ExactDecimal | None
    executed_at: ZonedTime


@dataclass(frozen=True)
class ParsedRow:
    # None when the row is not a completed execution; `skip_reason` then says why.
    fill: NormalizedFill | None
    skip_reason: str | None = None
    warning: str | None = None


class RowError(ValueError):
    """A row that cannot be read. The message names the column and never quotes its value."""


class Capabilities(BaseModel):
    model_config = ConfigDict(frozen=True)

    csv: bool
    api: bool
    funding: bool
    orders: bool
    positions: bool


class ExchangeAdapter(Protocol):
    key: str
    name: str
    # The non-secret settings of a connection. It must forbid extra fields, because what it
    # accepts is stored and returned in plain text.
    config_model: type[BaseModel]
    capabilities: Capabilities


@runtime_checkable
class CsvAdapter(ExchangeAdapter, Protocol):
    """An exchange whose trades come in as a CSV file."""

    # The headers a CSV export must have.
    csv_columns: tuple[str, ...]

    def parse_row(self, row: Mapping[str, str]) -> ParsedRow: ...


class ConfigRejected(Exception):
    """The exchange says these settings cannot be used. Maps setting names to messages."""

    def __init__(self, fields: dict[str, str]) -> None:
        super().__init__("The exchange refused the settings")
        self.fields = fields


class ExchangeUnreachable(Exception):
    """The exchange did not answer, or answered with something unreadable."""


@runtime_checkable
class ConfigChecker(Protocol):
    """An adapter that can ask the exchange whether a connection's settings are usable."""

    def check_config(self, config: dict[str, Any]) -> None:
        """Raises `ConfigRejected` or `ExchangeUnreachable`. Stores and returns nothing."""
        ...
