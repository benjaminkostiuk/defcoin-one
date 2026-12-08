"""Cloudflare R2, through its S3-compatible API."""

from collections.abc import Iterator
from contextlib import contextmanager

import boto3
from botocore.config import Config
from botocore.exceptions import BotoCoreError, ClientError

from app.storage.base import StorageError

CONFIG = Config(
    signature_version="s3v4",
    # R2 does not list the newer default checksum headers as supported.
    request_checksum_calculation="when_required",
    response_checksum_validation="when_required",
    connect_timeout=5,
    read_timeout=30,
    retries={"max_attempts": 3, "mode": "standard"},
)

# The status report waits for this answer, so it gives up sooner and does not retry.
CHECK_CONFIG = CONFIG.merge(
    Config(
        connect_timeout=3,
        read_timeout=3,
        retries={"total_max_attempts": 1, "mode": "standard"},
    )
)


@contextmanager
def storage_errors() -> Iterator[None]:
    """Keep the library's messages, which can quote the endpoint, out of logs."""
    try:
        yield
    except ClientError as error:
        raise StorageError(error.response.get("Error", {}).get("Code", "ClientError")) from None
    except BotoCoreError as error:
        raise StorageError(type(error).__name__) from None


class R2Store:
    def __init__(
        self, endpoint_url: str, bucket: str, access_key_id: str, secret_access_key: str
    ) -> None:
        self.bucket = bucket
        self.client, self.checker = (
            boto3.client(
                "s3",
                endpoint_url=endpoint_url,
                aws_access_key_id=access_key_id,
                aws_secret_access_key=secret_access_key,
                region_name="auto",
                config=config,
            )
            for config in (CONFIG, CHECK_CONFIG)
        )

    def check(self) -> None:
        # Reads no objects, and a token limited to the bucket may ask it.
        with storage_errors():
            self.checker.head_bucket(Bucket=self.bucket)

    def put(self, key: str, content: bytes, content_type: str) -> None:
        with storage_errors():
            self.client.put_object(
                Bucket=self.bucket, Key=key, Body=content, ContentType=content_type
            )

    def delete(self, key: str) -> None:
        with storage_errors():
            self.client.delete_object(Bucket=self.bucket, Key=key)

    def signed_url(self, key: str, seconds: int) -> str:
        # Worked out locally; nothing is sent to R2.
        with storage_errors():
            url: str = self.client.generate_presigned_url(
                "get_object", Params={"Bucket": self.bucket, "Key": key}, ExpiresIn=seconds
            )
        return url
