from collections.abc import Mapping

from pydantic import BaseModel, ConfigDict, Field, StrictBool

from app.exchanges.base import Capabilities, ParsedRow
from app.exchanges.variational import trades_csv


class VariationalConfig(BaseModel):
    model_config = ConfigDict(extra="forbid")

    # The trades export has no fees or funding.
    assume_zero_costs: StrictBool = Field(default=True, title="Assume zero fees and funding")


class VariationalAdapter:
    key = "variational"
    name = "Variational"
    config_model: type[BaseModel] = VariationalConfig
    capabilities = Capabilities(csv=True, api=False, funding=False, orders=False, positions=False)
    csv_columns: tuple[str, ...] = trades_csv.COLUMNS

    def parse_row(self, row: Mapping[str, str]) -> ParsedRow:
        return trades_csv.parse_row(row)
