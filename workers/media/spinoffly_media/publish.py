"""Publishing through the posting service (Ayrshare), and the secrets format shared with the API."""
from __future__ import annotations

import base64
from dataclasses import dataclass
from typing import Any, Protocol

import httpx
from cryptography.hazmat.primitives.ciphers.aead import AESGCM

AYRSHARE_BASE_URL = "https://api.ayrshare.com/api"


class Secrets:
    """AES-256-GCM, stored as `v1:` + base64(iv[12] | ciphertext | tag[16]) — the API writes the same format."""

    def __init__(self, base64_key: str) -> None:
        key = base64.b64decode(base64_key)
        if len(key) != 32:
            raise ValueError("SECRETS_KEY must be 32 bytes, base64-encoded")
        self._aead = AESGCM(key)

    def decrypt(self, stored: str) -> str:
        if not stored.startswith("v1:"):
            raise ValueError("Unknown secret format")
        raw = base64.b64decode(stored[3:])
        return self._aead.decrypt(raw[:12], raw[12:], None).decode()

    def encrypt(self, plain: str) -> str:  # used by tests; the API encrypts in production
        import os

        iv = os.urandom(12)
        return "v1:" + base64.b64encode(iv + self._aead.encrypt(iv, plain.encode(), None)).decode()


@dataclass
class PublishRequest:
    platform: str
    title: str
    caption: str
    video_url: str


@dataclass
class PublishResult:
    external_id: str | None
    url: str | None


class PublishError(Exception):
    """`retryable` is True only when the post certainly did not go out (so sending again is safe)."""

    def __init__(self, message: str, retryable: bool) -> None:
        super().__init__(message)
        self.retryable = retryable


class UncertainPublish(Exception):
    """The request may have reached the platform; sending it again could post twice."""


class Publisher(Protocol):
    def publish(self, profile_key: str, request: PublishRequest) -> PublishResult: ...


# Ayrshare's names for platforms we name differently.
AYRSHARE_NAMES = {"x": "twitter"}


def ayrshare_body(req: PublishRequest) -> dict[str, Any]:
    name = AYRSHARE_NAMES.get(req.platform, req.platform)
    body: dict[str, Any] = {"post": req.caption, "platforms": [name], "mediaUrls": [req.video_url], "isVideo": True}
    if req.platform == "youtube":
        body["youTubeOptions"] = {"title": req.title[:100], "shorts": True, "visibility": "public"}
    elif req.platform == "instagram":
        body["instagramOptions"] = {"shareReelsFeed": True}
    elif req.platform == "facebook":
        body["faceBookOptions"] = {"reels": True, "title": req.title[:255]}
    return body


def parse_ayrshare(status_code: int, data: dict[str, Any], platform: str) -> PublishResult:
    platform = AYRSHARE_NAMES.get(platform, platform)
    # With a Profile-Key the result is wrapped in a `posts` array.
    entry = data["posts"][0] if isinstance(data.get("posts"), list) and data["posts"] else data
    for item in entry.get("postIds") or []:
        if item.get("platform") == platform and item.get("status") == "success":
            post_id = item.get("id")
            return PublishResult(None if post_id == "pending" else post_id, item.get("postUrl"))
    errors = entry.get("errors") or data.get("errors") or []
    message = "; ".join(str(e.get("message", e)) for e in errors if isinstance(e, dict)) or str(data.get("message") or f"Posting failed ({status_code})")
    # 429 and 5xx with a single platform mean nothing was posted; 4xx is a problem with the post itself.
    raise PublishError(message, retryable=status_code == 429 or status_code >= 500)


class AyrsharePublisher:
    def __init__(self, api_key: str, client: httpx.Client | None = None, base_url: str | None = None) -> None:
        self.api_key = api_key
        self.url = f"{(base_url or AYRSHARE_BASE_URL).rstrip('/')}/post"
        self.client = client or httpx.Client(timeout=httpx.Timeout(120.0, connect=10.0))

    def publish(self, profile_key: str, request: PublishRequest) -> PublishResult:
        headers = {"Authorization": f"Bearer {self.api_key}", "Profile-Key": profile_key}
        try:
            res = self.client.post(self.url, json=ayrshare_body(request), headers=headers)
        except (httpx.ConnectError, httpx.ConnectTimeout) as exc:
            raise PublishError(f"Could not reach the posting service: {exc}", retryable=True) from exc
        except httpx.HTTPError as exc:
            raise UncertainPublish(str(exc)) from exc
        try:
            data = res.json()
        except ValueError:
            data = {}
        return parse_ayrshare(res.status_code, data if isinstance(data, dict) else {}, request.platform)
