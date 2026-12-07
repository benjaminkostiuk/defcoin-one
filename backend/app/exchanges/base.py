from typing import Protocol

from pydantic import BaseModel, ConfigDict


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
