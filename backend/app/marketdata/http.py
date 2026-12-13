"""What the price sources share: reading JSON over HTTP and exact numbers."""

import logging
from collections.abc import Callable
from decimal import Decimal, InvalidOperation
from typing import Any

import httpx

from app.marketdata.base import MarketDataError

logger = logging.getLogger(__name__)

RETRY_DELAY_SECONDS = 0.5


def decimal(value: Any) -> Decimal:
    try:
        return Decimal(str(value))
    except InvalidOperation:
        raise MarketDataError("The price source sent a value that is not a number") from None


def optional_decimal(value: Any) -> Decimal | None:
    return decimal(value) if value not in (None, "") else None


def create_client(base_url: str) -> httpx.Client:
    return httpx.Client(
        base_url=base_url,
        timeout=httpx.Timeout(10, connect=5),
        headers={"Accept": "application/json", "User-Agent": "trade-journal"},
    )


def get_json(
    client: httpx.Client,
    path: str,
    params: dict[str, Any],
    *,
    retry_statuses: frozenset[int],
    sleep: Callable[[float], None],
) -> Any:
    """One GET, tried once more if the source did not answer or is busy."""
    for attempt in (1, 2):
        try:
            response = client.get(path, params=params)
        except httpx.TransportError as error:
            # The library's message can quote the address.
            reason = type(error).__name__
            if attempt == 2:
                raise MarketDataError(f"The price source did not answer ({reason})") from None
        else:
            if response.status_code not in retry_statuses or attempt == 2:
                break
        sleep(RETRY_DELAY_SECONDS)
    if response.status_code != 200:
        logger.warning("Price source answered %s for %s", response.status_code, path)
        raise MarketDataError(f"The price source answered {response.status_code}")
    try:
        return response.json()
    except ValueError:
        raise MarketDataError("The price source did not send JSON") from None
