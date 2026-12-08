from __future__ import annotations

from typing import Protocol

import boto3
from botocore.config import Config as BotoConfig

from .config import Config


class Storage(Protocol):
    def presigned_get(self, key: str, expires_seconds: int = 3600) -> str: ...
    def upload(self, path: str, key: str, content_type: str) -> None: ...
    def upload_bytes(self, data: bytes, key: str, content_type: str) -> None: ...
    def get_bytes(self, key: str) -> bytes: ...


class S3Storage:
    def __init__(self, cfg: Config) -> None:
        self._bucket = cfg.s3_bucket
        self._s3 = boto3.client(
            "s3",
            endpoint_url=cfg.s3_endpoint,
            region_name=cfg.s3_region,
            aws_access_key_id=cfg.s3_access_key_id,
            aws_secret_access_key=cfg.s3_secret_access_key,
            config=BotoConfig(signature_version="s3v4", s3={"addressing_style": "path"}, retries={"max_attempts": 5}),
        )

    def presigned_get(self, key: str, expires_seconds: int = 3600) -> str:
        return self._s3.generate_presigned_url(
            "get_object", Params={"Bucket": self._bucket, "Key": key}, ExpiresIn=expires_seconds
        )

    def upload(self, path: str, key: str, content_type: str) -> None:
        self._s3.upload_file(
            path, self._bucket, key,
            ExtraArgs={"ContentType": content_type, "CacheControl": "public, max-age=31536000, immutable"},
        )

    def upload_bytes(self, data: bytes, key: str, content_type: str) -> None:
        # Private data (e.g. transcripts): no long public cache header.
        self._s3.put_object(Bucket=self._bucket, Key=key, Body=data, ContentType=content_type)

    def get_bytes(self, key: str) -> bytes:
        return self._s3.get_object(Bucket=self._bucket, Key=key)["Body"].read()
