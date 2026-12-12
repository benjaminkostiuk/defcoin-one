from app.marketdata.base import MarketDataSource
from app.marketdata.binance import BinanceSource
from app.marketdata.coinbase import CoinbaseSource


def default_sources() -> dict[str, MarketDataSource]:
    """Every public price source, by the name stored with an instrument's match."""
    return {"coinbase": CoinbaseSource(), "binance": BinanceSource()}
