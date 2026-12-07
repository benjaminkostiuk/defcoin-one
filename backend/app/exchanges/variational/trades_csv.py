"""Rows of Variational's trades export."""

from collections.abc import Mapping

from pydantic import ValidationError

from app.exchanges.base import NormalizedFill, ParsedRow, RowError

COLUMNS = (
    "id",
    "created_at",
    "side",
    "instrument_type",
    "underlying",
    "price",
    "qty",
    "trade_type",
    "status",
    "liquidation_trigger_price",
)
CONFIRMED = "confirmed"
KNOWN_INSTRUMENT_TYPES = frozenset({"perpetual_future"})

# Which column to blame for a problem with each field of the fill.
COLUMN_FOR_FIELD = {
    "external_id": "id",
    "executed_at": "created_at",
    "side": "side",
    "kind": "trade_type",
    "quantity": "qty",
    "price": "price",
    "liquidation_trigger_price": "liquidation_trigger_price",
    "instrument.native_key": "underlying",
    "instrument.contract_type": "instrument_type",
    "instrument.base_asset": "underlying",
}


def parse_row(row: Mapping[str, str]) -> ParsedRow:
    if row["status"] != CONFIRMED:
        return ParsedRow(fill=None, skip_reason="status: only confirmed rows are imported")
    instrument_type = row["instrument_type"]
    try:
        fill = NormalizedFill.model_validate(
            {
                "external_id": row["id"],
                "instrument": {
                    "native_key": f"{instrument_type}:{row['underlying']}",
                    "contract_type": instrument_type,
                    "base_asset": row["underlying"],
                    "settle_asset": "USD",
                },
                "side": row["side"],
                "kind": row["trade_type"],
                "quantity": row["qty"],
                "price": row["price"],
                # The export has no fees.
                "fee": None,
                "liquidation_trigger_price": row["liquidation_trigger_price"] or None,
                "executed_at": row["created_at"],
            }
        )
    except ValidationError as error:
        # A bad instrument also breaks the key built from it; name the part that is at fault.
        problems = sorted(error.errors(), key=lambda p: p["loc"][-1] == "native_key")
        field = ".".join(map(str, problems[0]["loc"]))
        raise RowError(f"{COLUMN_FOR_FIELD.get(field, field)}: {problems[0]['msg']}") from None
    warning = (
        None
        if instrument_type in KNOWN_INSTRUMENT_TYPES
        else f"Unrecognized instrument_type: {instrument_type}"
    )
    return ParsedRow(fill=fill, warning=warning)
