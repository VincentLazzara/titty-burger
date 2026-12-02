"""Storage API helpers with the service role (docs/dev-plan/03, "Storage").

Objects live at `{user_id}/{sha256}` in `originals` or `derived`. Worker output goes to `derived`
and is referenced from job_complete outputs; the server checks the object and its size.
"""

from __future__ import annotations

import hashlib
from dataclasses import dataclass
from pathlib import Path
from typing import Any
from urllib.parse import quote

import httpx

from .jobs import RpcError, auth_headers

BUCKETS = ("originals", "derived")


class IntegrityError(Exception):
    """Downloaded bytes do not match the asset's sha256 or size."""


@dataclass(frozen=True)
class StoredObject:
    bucket: str
    path: str
    sha256: str
    bytes: int
    created: bool  # false when the object was already there (same bytes, same path)


def output_asset(
    obj: StoredObject,
    role: str,
    mime: str,
    *,
    width: int | None = None,
    height: int | None = None,
    source_image_url: str | None = None,
    asset_id: str | None = None,
) -> dict[str, Any]:
    """A job_complete output for an uploaded object.

    The server sets item_id, bucket, path and state."""
    fields: dict[str, Any] = {"role": role, "mime": mime, "bytes": obj.bytes, "sha256": obj.sha256}
    if width is not None:
        fields["width"] = width
    if height is not None:
        fields["height"] = height
    if source_image_url is not None:
        fields["source_image_url"] = source_image_url
    out: dict[str, Any] = {"entity": "assets", "fields": fields}
    if asset_id:
        out["id"] = asset_id
    return out


class Storage:
    def __init__(self, base_url: str, key: str, client: httpx.AsyncClient) -> None:
        self.base = base_url.rstrip("/") + "/storage/v1"
        self.headers = auth_headers(key)
        self.client = client

    def _url(self, bucket: str, path: str) -> str:
        return f"{self.base}/object/{quote(bucket)}/{quote(path, safe='/')}"

    @staticmethod
    def _error(name: str, response: httpx.Response) -> RpcError:
        try:
            body = response.json()
        except ValueError:
            body = {}
        # Storage answers some errors with HTTP 400 and the real status in the body.
        status = int(body.get("statusCode") or response.status_code)
        return RpcError(
            name, status, body.get("code") or body.get("error"), body.get("message", "")
        )

    async def download_to(
        self,
        bucket: str,
        path: str,
        dest: Path,
        *,
        sha256: str | None = None,
        expected_bytes: int | None = None,
    ) -> int:
        """Streams an object to dest and checks its sha256 and size when given. Returns the size."""
        digest, size = hashlib.sha256(), 0
        try:
            async with self.client.stream(
                "GET", self._url(bucket, path), headers=self.headers
            ) as response:
                if response.status_code != 200:
                    await response.aread()
                    raise self._error("storage_download", response)
                with dest.open("wb") as f:
                    async for chunk in response.aiter_bytes():
                        digest.update(chunk)
                        size += len(chunk)
                        f.write(chunk)
        except httpx.HTTPError as e:
            raise RpcError("storage_download", None, type(e).__name__, "request failed") from e
        if sha256 is not None and digest.hexdigest() != sha256.lower():
            raise IntegrityError(f"{bucket}/{path}: sha256 differs")
        if expected_bytes is not None and size != expected_bytes:
            raise IntegrityError(f"{bucket}/{path}: {size} bytes, expected {expected_bytes}")
        return size

    async def download(
        self,
        bucket: str,
        path: str,
        *,
        sha256: str | None = None,
        expected_bytes: int | None = None,
    ) -> bytes:
        """An object in memory, checked against sha256 and size when given."""
        try:
            response = await self.client.get(self._url(bucket, path), headers=self.headers)
        except httpx.HTTPError as e:
            raise RpcError("storage_download", None, type(e).__name__, "request failed") from e
        if response.status_code != 200:
            raise self._error("storage_download", response)
        data = response.content
        if sha256 is not None and hashlib.sha256(data).hexdigest() != sha256.lower():
            raise IntegrityError(f"{bucket}/{path}: sha256 differs")
        if expected_bytes is not None and len(data) != expected_bytes:
            raise IntegrityError(f"{bucket}/{path}: {len(data)} bytes, expected {expected_bytes}")
        return data

    async def upload(self, bucket: str, path: str, data: bytes, mime: str) -> bool:
        """Creates the object. Returns False when it exists: paths are content hashes."""
        try:
            response = await self.client.post(
                self._url(bucket, path),
                content=data,
                headers={**self.headers, "Content-Type": mime, "x-upsert": "false"},
            )
        except httpx.HTTPError as e:
            raise RpcError("storage_upload", None, type(e).__name__, "request failed") from e
        if response.status_code == 200:
            return True
        error = self._error("storage_upload", response)
        if error.status == 409:
            return False
        raise error

    async def upload_derived(self, user_id: str, data: bytes, mime: str) -> StoredObject:
        """Uploads worker output to derived/{user_id}/{sha256}."""
        sha = hashlib.sha256(data).hexdigest()
        path = f"{user_id}/{sha}"
        created = await self.upload("derived", path, data, mime)
        return StoredObject("derived", path, sha, len(data), created)

    async def remove(self, bucket: str, paths: list[str]) -> list[str]:
        """Removes objects through the Storage API (rows and files). Returns the paths removed."""
        try:
            response = await self.client.request(
                "DELETE",
                f"{self.base}/object/{quote(bucket)}",
                json={"prefixes": paths},
                headers=self.headers,
            )
        except httpx.HTTPError as e:
            raise RpcError("storage_remove", None, type(e).__name__, "request failed") from e
        if response.status_code != 200:
            raise self._error("storage_remove", response)
        return [row["name"] for row in response.json()]
