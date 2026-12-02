"""Helpers for pytest:worker/archive: a fake web, image bytes and a way to run one archive job."""

from __future__ import annotations

import hashlib
import io
from collections.abc import Callable
from pathlib import Path
from typing import Any

import httpx
from PIL import Image
from saver_worker.handlers.archive import make_handler
from saver_worker.jobs import Job, run_job
from saver_worker.main import Config
from tests.stack import OwnJobsApi, Stack, User

FIXTURES = Path(__file__).parent / "fixtures"
PUBLIC = ["93.184.216.34"]
HOSTS = {
    "blog.example.com": PUBLIC,
    "img.example.com": PUBLIC,
    "spa.example.com": PUBLIC,
    "news.example.com": PUBLIC,
    "hibid.com": PUBLIC,
    "www.amazon.com": PUBLIC,
    "internal.example.com": ["10.0.0.5"],
}


def worker_config(stack: Stack) -> Config:
    return Config(
        supabase_url=stack.url,
        service_role_key=stack.service_key,
        queues=("archive",),
        concurrency=2,
        vt_seconds=60,
        heartbeat_seconds=1.0,
        poll_seconds=0.2,
        poll_max_seconds=0.5,
        metrics_seconds=60,
        shutdown_grace_seconds=5,
    )


def fixture(name: str) -> bytes:
    return (FIXTURES / name).read_bytes()


def image_bytes(color: tuple[int, int, int], size: tuple[int, int] = (8, 6), fmt: str = "PNG"):
    out = io.BytesIO()
    Image.new("RGB", size, color).save(out, fmt)
    return out.getvalue()


class Site:
    """A fake web. Routes are (host, path); every request is recorded as host + path."""

    def __init__(self) -> None:
        self.routes: dict[tuple[str, str], Callable[[], httpx.Response]] = {}
        self.requests: list[str] = []

    def add(
        self,
        host: str,
        path: str,
        body: bytes = b"",
        content_type: str | None = "text/html; charset=utf-8",
        status: int = 200,
        headers: dict[str, str] | None = None,
    ) -> None:
        all_headers = dict(headers or {})
        if content_type:
            all_headers["content-type"] = content_type

        def respond() -> httpx.Response:
            return httpx.Response(status, headers=all_headers, content=body)

        self.routes[(host, path)] = respond

    def fail(self, host: str, path: str, error: Exception) -> None:
        def respond() -> httpx.Response:
            raise error

        self.routes[(host, path)] = respond

    def redirect(self, host: str, path: str, to: str) -> None:
        self.add(host, path, status=302, headers={"location": to}, content_type=None)

    def image(self, host: str, path: str, data: bytes, content_type: str = "image/png") -> None:
        self.add(host, path, data, content_type=content_type)

    def handle(self, request: httpx.Request) -> httpx.Response:
        host, path = request.headers["host"], request.url.raw_path.decode()
        self.requests.append(host + path)
        route = self.routes.get((host, path))
        return route() if route else httpx.Response(404, content=b"not found")

    def transport(self) -> httpx.MockTransport:
        return httpx.MockTransport(self.handle)

    async def resolve(self, host: str) -> list[str]:
        return HOSTS.get(host, [])

    def requested(self, host: str) -> list[str]:
        return [r for r in self.requests if r.split("/", 1)[0] == host]


class Runner:
    """Runs the archive handler on a claimed job, as the worker loop does."""

    def __init__(self, stack: Stack, user: User, api: OwnJobsApi, storage, site: Site) -> None:
        self.stack, self.user, self.api, self.storage, self.site = stack, user, api, storage, site
        self.handler = make_handler(resolve=site.resolve, transport=site.transport())

    async def claim(self, item_id: str) -> Job:
        job_id = str(self.stack.job(item_id, "archive")["id"])
        return await self.api.claim_job("archive", job_id)

    async def run(self, item_id: str) -> str:
        job = await self.claim(item_id)
        return await run_job(job, self.handler, self.api, self.storage)

    def reading(self, item_id: str) -> dict[str, Any]:
        row = self.stack.one("select * from public.reading_content where id = %s", item_id)
        assert row is not None
        return row

    def assets(self, item_id: str, role: str) -> list[dict[str, Any]]:
        return self.stack.sql(
            "select * from public.assets where item_id = %s and role = %s order by created_at, id",
            item_id,
            role,
        )

    async def article_html(self, item_id: str) -> str:
        [html] = self.assets(item_id, "article_html")
        data = await self.storage.download(html["bucket"], html["storage_path"])
        assert hashlib.sha256(data).hexdigest() == html["sha256"]
        return data.decode()

    async def push_snapshot(self, item_id: str, changes: list, data: bytes) -> str:
        """Pushes the article with its snapshot in one batch, uploads the bytes and releases the
        archive job."""
        asset_id, asset = self.user.new_asset(item_id, data, "snapshot", "text/html")
        self.user.push(*changes, asset)
        path = f"{self.user.id}/{hashlib.sha256(data).hexdigest()}"
        await self.storage.upload("originals", path, data, "text/html")
        assert self.user.mark_uploaded(asset_id)["status"] == "applied"
        return asset_id
