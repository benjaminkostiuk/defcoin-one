from collections.abc import Mapping

from pydantic import BaseModel, ConfigDict

from app.exchanges.base import Capabilities, ParsedRow
from app.exchanges.variational import trades_csv


class VariationalConfig(BaseModel):
    """No settings. Anything sent is refused."""

    model_config = ConfigDict(extra="forbid")


class VariationalAdapter:
    key = "variational"
    name = "Variational"
    config_model: type[BaseModel] = VariationalConfig
    capabilities = Capabilities(csv=True, api=False, funding=False, orders=False, positions=False)
    csv_columns: tuple[str, ...] = trades_csv.COLUMNS

    def parse_row(self, row: Mapping[str, str]) -> ParsedRow:
        return trades_csv.parse_row(row)
