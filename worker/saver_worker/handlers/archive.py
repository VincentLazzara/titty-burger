"""The `archive` handler: article cleanup and image rehost (docs/dev-plan/03, "Handler contracts").

Input is a Firefox `snapshot` asset (sanitized again here) or the item's `source_url`, fetched under
the fetch policy and extracted with trafilatura. Output: `article_image` assets (at most 50, 10 MB
each, fetched through the policy and its deny-list), one `article_html` asset that points at them
with `saver-asset://<asset_id>`, and the `reading_content` row.
"""

from __future__ import annotations

import asyncio
import io
import logging
import os
import time
import uuid
from collections.abc import Callable
from dataclasses import dataclass
from typing import Any

import httpx
from PIL import Image

from ..fetch_policy import (
    ARCHIVE_HTML,
    ARCHIVE_IMAGE,
    ARCHIVE_MAX_IMAGES,
    FetchResult,
    Limits,
    PolicyError,
    Resolver,
    fetch,
    system_resolver,
)
from ..jobs import Handler, JobContext, JobError, RpcError, log_event
from ..storage import IntegrityError, StoredObject, output_asset
from . import article as html

HINT = "Open it in Firefox and save again."
USER_AGENT = "Mozilla/5.0 (compatible; SaverArchiver/1.0)"
IMAGE_CONCURRENCY = 6
# Postgres refuses a tsvector over 1 MB; the full text stays in article_html.
CONTENT_TEXT_LIMIT = 400_000
MAX_IMAGE_PIXELS = 50_000_000
IMAGE_MIMES = {
    "JPEG": "image/jpeg",
    "PNG": "image/png",
    "GIF": "image/gif",
    "WEBP": "image/webp",
    "AVIF": "image/avif",
}
# Policy refusals that no retry fixes, shown as "unsupported" (not a failure).
UNSUPPORTED = {
    "denied_host": f"Saver does not read this site on the server. {HINT}",
    "not_html": "This link is not a web page, so Saver cannot archive it.",
    "scheme": "Saver can archive only http and https links.",
    "port": "Saver can archive only links on the standard web ports.",
    "invalid_url": "This link is not a valid web address.",
    "private_address": "Saver cannot archive pages on private network addresses.",
}
FORBIDDEN_STATUSES = frozenset({401, 402, 403, 451})
RETRYABLE_STATUSES = frozenset({408, 425, 429})


@dataclass(frozen=True)
class Rehosted:
    asset_id: str
    url: str
    obj: StoredObject
    mime: str
    width: int
    height: int


def uuid7() -> str:
    """Time-ordered ids, as the clients make them (docs/dev-plan/02, section 1)."""
    raw = bytearray((time.time_ns() // 1_000_000).to_bytes(6, "big") + os.urandom(10))
    raw[6] = (raw[6] & 0x0F) | 0x70
    raw[8] = (raw[8] & 0x3F) | 0x80
    return str(uuid.UUID(bytes=bytes(raw)))


def fetch_failure(error: PolicyError | httpx.HTTPError) -> JobError:
    """Maps a failed page fetch to the job outcome the user sees (DEC-10)."""
    if isinstance(error, httpx.HTTPError):
        return JobError(f"The page could not be downloaded. {HINT}", code="fetch_network")
    reason = error.reason
    if reason in UNSUPPORTED:
        return JobError(UNSUPPORTED[reason], retryable=False, outcome="unsupported", code=reason)
    if reason == "too_large":
        message = f"The page is too large to archive. {HINT}"
        return JobError(message, retryable=False, code=reason)
    if reason == "too_many_redirects":
        return JobError(f"The link redirects too many times. {HINT}", retryable=False, code=reason)
    if reason == "timeout":
        return JobError(f"The page took too long to download. {HINT}", code=reason)
    if reason == "upstream_status":
        status = int(error.detail or 0)
        if status in FORBIDDEN_STATUSES:
            message = f"The site did not allow the download. {HINT}"
            return JobError(message, retryable=False, code=f"{reason}_{status}")
        retryable = status >= 500 or status in RETRYABLE_STATUSES
        message = f"The page could not be downloaded. {HINT}"
        return JobError(message, retryable=retryable, code=f"{reason}_{status}")
    return JobError(f"The page could not be downloaded. {HINT}", code=reason)


def inspect_image(data: bytes) -> tuple[str, int, int] | None:
    """(mime, width, height) of a raster image that clients can show, else None. Only the header
    is read. SVG is refused: it can carry scripts."""
    try:
        with Image.open(io.BytesIO(data)) as image:
            mime = IMAGE_MIMES.get(image.format or "")
            width, height = image.size
    except (OSError, ValueError, SyntaxError, Image.DecompressionBombError):
        return None
    if mime is None or min(width, height) < 2 or width * height > MAX_IMAGE_PIXELS:
        return None
    return mime, width, height


class Archiver:
    def __init__(
        self, resolve: Resolver, transport: httpx.AsyncBaseTransport | None = None
    ) -> None:
        self.resolve, self.transport = resolve, transport

    async def get(self, url: str, limits: Limits, accept: str) -> FetchResult:
        return await fetch(
            url,
            limits,
            resolve=self.resolve,
            transport=self.transport,
            headers={"User-Agent": USER_AGENT, "Accept": accept},
        )

    async def run(self, ctx: JobContext) -> list[dict[str, Any]]:
        job = ctx.job
        source_url = job.inputs.get("source_url")
        assets = job.inputs.get("assets") or []
        snapshot = next((a for a in assets if a["role"] == "snapshot"), None)
        if snapshot is not None:
            article = await self.from_snapshot(ctx, snapshot, source_url)
            extracted_by = "extension_dom"
        else:
            article = await self.from_url(ctx, source_url)
            extracted_by = "server_fetch"

        root = html.fragment(article.html)
        text = html.plain_text(root)
        images = await self.rehost(ctx, html.image_urls(root))
        html.rewrite_images(root, {url: image.asset_id for url, image in images.items()})
        stored = await ctx.storage.upload_derived(
            job.user_id, html.finalize(root).encode(), "text/html; charset=utf-8"
        )

        html_id = uuid7()
        outputs = [
            output_asset(
                image.obj,
                "article_image",
                image.mime,
                width=image.width,
                height=image.height,
                source_image_url=image.url,
                asset_id=image.asset_id,
            )
            for image in {image.asset_id: image for image in images.values()}.values()
        ]
        outputs.append(output_asset(stored, "article_html", "text/html", asset_id=html_id))
        outputs.append(
            {
                "entity": "reading_content",
                "fields": {
                    "state": "available",
                    "extracted_by": extracted_by,
                    "html_asset_id": html_id,
                    "word_count": html.word_count(text),
                    "byline": article.byline,
                    "content_text": text[:CONTENT_TEXT_LIMIT],
                },
            }
        )
        return outputs

    async def from_snapshot(
        self, ctx: JobContext, snapshot: dict[str, Any], source_url: str | None
    ) -> html.Article:
        if snapshot["bytes"] > ARCHIVE_HTML.max_bytes:
            raise JobError(
                "The saved page is too large to archive.",
                retryable=False,
                outcome="unsupported",
                code="snapshot_too_large",
            )
        try:
            raw = await ctx.storage.download(
                snapshot["bucket"],
                snapshot["path"],
                sha256=snapshot["sha256"],
                expected_bytes=snapshot["bytes"],
            )
        except IntegrityError as e:
            raise JobError("The saved page could not be read.", code="snapshot_corrupt") from e
        article = await self.parse(ctx, html.from_snapshot, raw, source_url)
        if article is None:
            raise JobError(
                f"The saved page has no article text. {HINT}",
                retryable=False,
                code="no_content",
            )
        return article

    async def parse(self, ctx: JobContext, parser: Callable[..., html.Article | None], *args: Any):
        """Runs a parser off the event loop. A parser crash counts as "no article text", because
        the same page crashes it again."""
        try:
            return await asyncio.to_thread(parser, *args)
        except Exception as e:
            log_event(logging.ERROR, "archive_parse_failed", **ctx.job.ids, error=type(e).__name__)
            return None

    async def from_url(self, ctx: JobContext, source_url: str | None) -> html.Article:
        if not source_url:
            raise JobError(
                "This item has no web address to archive.",
                retryable=False,
                outcome="unsupported",
                code="no_url",
            )
        try:
            page = await self.get(source_url, ARCHIVE_HTML, "text/html,application/xhtml+xml")
        except (PolicyError, httpx.HTTPError) as e:
            raise fetch_failure(e) from e
        article = await self.parse(ctx, html.from_page, page.body, page.url)
        if article is None:
            raise JobError(
                f"No article text was found on the page. {HINT}", retryable=False, code="no_content"
            )
        return article

    async def rehost(self, ctx: JobContext, urls: list[str]) -> dict[str, Rehosted]:
        """Fetches and stores the images. An image that cannot be fetched or is not a plain raster
        image is skipped: the article stays readable without it."""
        wanted = urls[:ARCHIVE_MAX_IMAGES]
        gate = asyncio.Semaphore(IMAGE_CONCURRENCY)
        storage_failed: list[RpcError] = []

        async def one(url: str) -> Rehosted | None:
            async with gate:
                try:
                    page = await self.get(url, ARCHIVE_IMAGE, "image/avif,image/webp,image/*")
                except (PolicyError, httpx.HTTPError):
                    return None
                info = await asyncio.to_thread(inspect_image, page.body)
                if info is None:
                    return None
                mime, width, height = info
                try:
                    obj = await ctx.storage.upload_derived(ctx.job.user_id, page.body, mime)
                except RpcError as e:
                    storage_failed.append(e)
                    return None
                return Rehosted(uuid7(), url, obj, mime, width, height)

        results = await asyncio.gather(*(one(url) for url in wanted))
        if storage_failed:
            raise JobError("An image could not be stored.", code="image_storage")
        # Two URLs with the same bytes share one asset.
        by_sha: dict[str, Rehosted] = {}
        done = {
            url: by_sha.setdefault(r.obj.sha256, r)
            for url, r in zip(wanted, results, strict=True)
            if r is not None
        }
        log_event(
            logging.INFO,
            "archive_images",
            **ctx.job.ids,
            found=len(urls),
            rehosted=len(by_sha),
            skipped=len(urls) - len(done),
        )
        return done


def make_handler(
    *, resolve: Resolver = system_resolver, transport: httpx.AsyncBaseTransport | None = None
) -> Handler:
    """The archive handler. Tests pass a resolver and a mock transport; the worker uses the
    defaults."""
    return Archiver(resolve, transport).run
