import logging
import re
from typing import Annotated, Any

import httpx
from pydantic import AfterValidator, BaseModel, BeforeValidator, ConfigDict, Field
from pydantic_core import PydanticCustomError

from app.exchanges.base import Capabilities, ConfigRejected, ExchangeUnreachable

logger = logging.getLogger(__name__)

# The one host we ever call, fixed in code so no setting can redirect a request. Mainnet only.
BASE_URL = "https://api.hyperliquid.xyz"
ADDRESS_PATTERN = r"^0x[0-9a-fA-F]{40}$"
# A private key is 32 bytes, which is what makes it easy to paste by mistake.
PRIVATE_KEY_SHAPE = re.compile(r"^(0x)?[0-9a-fA-F]{64}$")
# Roles `userRole` answers with that we take. The rest are refused, with the reason.
ACCEPTED_ROLES = frozenset({"user", "subAccount"})
REFUSED_ROLES = {
    "missing": "No Hyperliquid account has used this address",
    "agent": "This is an agent wallet. Use the master or sub-account address",
    "vault": "This is a vault. Use your own master or sub-account address",
}


def clean_address(value: object) -> str:
    """The text of a wallet address. The messages never quote the input, which may be a key."""
    if not isinstance(value, str):
        raise PydanticCustomError("address_type", "Enter the 0x wallet address")
    text = value.strip()
    if PRIVATE_KEY_SHAPE.match(text):
        raise PydanticCustomError(
            "looks_like_key", "That looks like a private key. Paste the wallet address instead"
        )
    if not re.match(ADDRESS_PATTERN, text):
        raise PydanticCustomError(
            "address_shape", "Enter the 0x wallet address: 0x followed by 40 hex characters"
        )
    return text


class HyperliquidConfig(BaseModel):
    """The master or sub-account address. Never a key: Hyperliquid has no read-only one."""

    model_config = ConfigDict(extra="forbid")

    # Public on chain, so it is stored as plain config. Lowercase makes duplicates comparable.
    address: Annotated[str, BeforeValidator(clean_address), AfterValidator(str.lower)] = Field(
        title="Wallet address",
        description="The 0x address of your account or sub-account. Never a private key.",
        pattern=ADDRESS_PATTERN,
    )


class HyperliquidAdapter:
    key = "hyperliquid"
    name = "Hyperliquid"
    config_model: type[BaseModel] = HyperliquidConfig
    # Nothing is collected yet: no CSV exists and the fetch adapter is a later step.
    capabilities = Capabilities(csv=False, api=False, funding=False, orders=False, positions=False)

    def __init__(self, transport: httpx.BaseTransport | None = None) -> None:
        self.transport = transport

    def user_role(self, address: str) -> str:
        """What Hyperliquid knows this address as. The info endpoint needs no key."""
        try:
            with httpx.Client(
                base_url=BASE_URL,
                timeout=httpx.Timeout(10, connect=5),
                headers={"Accept": "application/json", "User-Agent": "trade-journal"},
                transport=self.transport,
            ) as client:
                response = client.post("/info", json={"type": "userRole", "user": address})
        except httpx.TransportError as error:
            # The library's message can quote the address.
            raise ExchangeUnreachable(type(error).__name__) from None
        if response.status_code != 200:
            logger.warning("Hyperliquid answered %s to a role check", response.status_code)
            raise ExchangeUnreachable(f"Status {response.status_code}")
        try:
            role = response.json()["role"]
        except ValueError, KeyError, TypeError:
            raise ExchangeUnreachable("Unexpected answer") from None
        if not isinstance(role, str):
            raise ExchangeUnreachable("Unexpected answer")
        return role

    def check_config(self, config: dict[str, Any]) -> None:
        role = self.user_role(config["address"])
        if role in ACCEPTED_ROLES:
            return
        if role in REFUSED_ROLES:
            raise ConfigRejected({"address": REFUSED_ROLES[role]})
        raise ExchangeUnreachable("Unexpected answer")
