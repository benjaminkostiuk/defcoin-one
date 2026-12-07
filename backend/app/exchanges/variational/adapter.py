from pydantic import BaseModel, ConfigDict, Field, StrictBool

from app.exchanges.base import Capabilities


class VariationalConfig(BaseModel):
    model_config = ConfigDict(extra="forbid")

    # The trades export has no fees or funding.
    assume_zero_costs: StrictBool = Field(default=True, title="Assume zero fees and funding")


class VariationalAdapter:
    key = "variational"
    name = "Variational"
    config_model: type[BaseModel] = VariationalConfig
    capabilities = Capabilities(csv=True, api=False, funding=False, orders=False, positions=False)
