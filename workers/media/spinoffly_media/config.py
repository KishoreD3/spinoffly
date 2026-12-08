from __future__ import annotations

import os
import socket
from dataclasses import dataclass


@dataclass(frozen=True)
class Config:
    database_url: str
    s3_endpoint: str
    s3_region: str
    s3_bucket: str
    s3_access_key_id: str
    s3_secret_access_key: str
    concurrency: int
    worker_id: str
    poll_seconds: float
    stale_lock_minutes: int
    sarvam_api_key: str | None
    anthropic_api_key: str | None
    find_model: str
    caption_model: str
    ayrshare_api_key: str | None = None
    secrets_key: str | None = None
    media_public_base_url: str | None = None
    ayrshare_base_url: str | None = None

    @staticmethod
    def from_env() -> "Config":
        def need(name: str) -> str:
            value = os.environ.get(name)
            if not value:
                raise RuntimeError(f"{name} is not set")
            return value

        return Config(
            database_url=need("DATABASE_URL"),
            s3_endpoint=need("S3_ENDPOINT"),
            s3_region=os.environ.get("S3_REGION", "auto"),
            s3_bucket=need("S3_BUCKET"),
            s3_access_key_id=need("S3_ACCESS_KEY_ID"),
            s3_secret_access_key=need("S3_SECRET_ACCESS_KEY"),
            concurrency=int(os.environ.get("WORKER_CONCURRENCY", "2")),
            worker_id=os.environ.get("WORKER_ID") or f"{socket.gethostname()}-{os.getpid()}",
            poll_seconds=float(os.environ.get("WORKER_POLL_SECONDS", "5")),
            stale_lock_minutes=int(os.environ.get("WORKER_STALE_LOCK_MINUTES", "30")),
            sarvam_api_key=os.environ.get("SARVAM_API_KEY") or None,
            anthropic_api_key=os.environ.get("ANTHROPIC_API_KEY") or None,
            find_model=os.environ.get("CLIP_FIND_MODEL", "claude-sonnet-5-5"),
            caption_model=os.environ.get("CAPTION_MODEL", "claude-sonnet-5-5"),
            ayrshare_api_key=os.environ.get("AYRSHARE_API_KEY") or None,
            secrets_key=os.environ.get("SECRETS_KEY") or None,
            media_public_base_url=os.environ.get("MEDIA_PUBLIC_BASE_URL") or None,
            ayrshare_base_url=os.environ.get("AYRSHARE_BASE_URL") or None,
        )
