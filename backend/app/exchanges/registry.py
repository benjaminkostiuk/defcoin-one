"""The supported exchanges. Adding one means an adapter and an entry here (C-5)."""

from app.exchanges.base import ExchangeAdapter
from app.exchanges.hyperliquid import HyperliquidAdapter
from app.exchanges.variational import VariationalAdapter

ADAPTERS: dict[str, ExchangeAdapter] = {
    adapter.key: adapter for adapter in (VariationalAdapter(), HyperliquidAdapter())
}
