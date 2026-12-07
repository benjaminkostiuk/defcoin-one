"""Which exchanges can be connected, and what each one asks for (C-1)."""

from typing import Literal

from fastapi import APIRouter
from pydantic import BaseModel

from app.api.schemas import ConfigField, ExchangeList, ExchangeResponse
from app.core.errors import error_responses
from app.exchanges.registry import ADAPTERS

router = APIRouter(prefix="/exchanges", tags=["exchanges"])

FIELD_TYPES: dict[object, Literal["boolean", "string"]] = {bool: "boolean", str: "string"}


def config_fields(model: type[BaseModel]) -> list[ConfigField]:
    """Read from the model that validates the config, so the two cannot drift apart."""
    return [
        ConfigField(
            name=name,
            label=field.title or name,
            type=FIELD_TYPES[field.annotation],
            required=field.is_required(),
            default=None if field.is_required() else field.get_default(),
        )
        for name, field in model.model_fields.items()
    ]


@router.get("", responses=error_responses(503))
def list_exchanges() -> ExchangeList:
    return ExchangeList(
        items=[
            ExchangeResponse(
                key=adapter.key,
                name=adapter.name,
                capabilities=adapter.capabilities,
                config_fields=config_fields(adapter.config_model),
            )
            for adapter in ADAPTERS.values()
        ]
    )
