"""What the app needs from wherever image files are kept."""

from typing import Protocol


class StorageError(Exception):
    """The storage service could not be reached or refused. The message carries no address."""


class ImageStore(Protocol):
    def put(self, key: str, content: bytes, content_type: str) -> None: ...

    def delete(self, key: str) -> None: ...

    def signed_url(self, key: str, seconds: int) -> str:
        """A link that reads one object without logging in, until it expires."""
        ...
