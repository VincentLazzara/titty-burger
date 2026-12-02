"""pytest:worker/archive: the archive handler on the local stack with a fake web.

One test per DEC-10 class (static page, single-page app through the snapshot, paywalled snapshot,
server fetch failure), then the image rules, the fetch policy and the stored HTML.
"""

import asyncio
import hashlib
import itertools
import re
import string

import httpx
import pytest
from saver_worker.handlers import Registry, default_registry
from saver_worker.handlers.archive import CONTENT_TEXT_LIMIT, make_handler
from saver_worker.main import Worker
from tests.archive.support import fixture, image_bytes, worker_config

pytestmark = pytest.mark.anyio

HINT = "Open it in Firefox and save again."
BRIDGE = "https://blog.example.com/news/harbor-bridge"
ASSET_SRC = re.compile(r'<img src="saver-asset://([0-9a-f-]{36})"')


def test_default_registry_has_the_archive_handler():
    assert "archive" in default_registry().kinds()


async def test_static_page_is_fetched_cleaned_and_archived(stack, user, run, site):
    site.add("blog.example.com", "/news/harbor-bridge", fixture("static-article.html"))
    site.image("blog.example.com", "/img/bridge.png", image_bytes((200, 30, 30), (40, 30)))
    site.image("img.example.com", "/plans/1961.jpg", image_bytes((30, 30, 200)), "image/jpeg")
    item, changes = user.article(BRIDGE)
    user.push(*changes)
    assert stack.job(item, "archive")["state"] == "queued"

    assert await run.run(item) == "done"

    reading = run.reading(item)
    assert reading["state"] == "available"
    assert reading["extracted_by"] == "server_fetch"
    assert reading["byline"] == "Marta Quill"
    assert reading["error"] is None
    assert 120 < reading["word_count"] < 220
    text = reading["content_text"]
    assert "first plan for a bridge across the harbor was drawn in 1961" in text
    assert "Most read" not in text and "Copyright" not in text

    html = await run.article_html(item)
    assert "<script" not in html and "<nav" not in html and "Most read" not in html
    ids = ASSET_SRC.findall(html)
    images = run.assets(item, "article_image")
    assert sorted(ids) == sorted(str(a["id"]) for a in images) and len(ids) == 2
    # The 404 image is not in the article, and nothing points at the network.
    assert "missing.png" not in html and "http://" not in html.replace("https://", "")
    assert not re.search(r'<img[^>]+src="https?:', html)
    by_url = {a["source_image_url"]: a for a in images}
    assert set(by_url) == {
        "https://blog.example.com/img/bridge.png",
        "https://img.example.com/plans/1961.jpg",
    }
    bridge = by_url["https://blog.example.com/img/bridge.png"]
    assert (bridge["mime"], bridge["width"], bridge["height"]) == ("image/png", 40, 30)
    assert by_url["https://img.example.com/plans/1961.jpg"]["acquisition"] == "worker"
    [html_asset] = run.assets(item, "article_html")
    assert reading["html_asset_id"] == html_asset["id"]
    assert (html_asset["mime"], html_asset["state"]) == ("text/html", "uploaded")
    assert stack.job(item, "archive")["state"] == "done"


async def test_single_page_app_needs_the_snapshot(stack, user, run, site):
    page = "https://spa.example.com/posts/tiny-database"
    site.add("spa.example.com", "/posts/tiny-database", fixture("spa-shell.html"))
    site.image("spa.example.com", "/media/log-diagram.png", image_bytes((10, 120, 60), (30, 20)))

    shell_item, changes = user.article(page)
    user.push(*changes)
    assert await run.run(shell_item) == "failed"
    reading = run.reading(shell_item)
    assert reading["state"] == "failed"
    assert reading["error"].endswith(HINT)
    assert not run.assets(shell_item, "article_html")

    item, changes = user.article(page, captured_by="extension")
    await run.push_snapshot(item, changes, fixture("spa-snapshot.html"))
    assert await run.run(item) == "done"

    reading = run.reading(item)
    assert (reading["state"], reading["extracted_by"]) == ("available", "extension_dom")
    assert reading["byline"] == "Okafor Reyes"
    assert "the log is the database" in reading["content_text"]
    assert "Compaction runs in the background" in await run.article_html(item)
    [image] = run.assets(item, "article_image")
    assert image["source_image_url"] == "https://spa.example.com/media/log-diagram.png"
    # The snapshot is the input: the page itself is not fetched for this item.
    assert site.requests.count("spa.example.com/posts/tiny-database") == 1


async def test_paywalled_snapshot_keeps_what_the_user_saw(user, run, site):
    item, changes = user.article(
        "https://news.example.com/finance/regional-bank", captured_by="extension"
    )
    await run.push_snapshot(item, changes, fixture("paywalled-snapshot.html"))

    assert await run.run(item) == "done"

    reading = run.reading(item)
    assert (reading["state"], reading["extracted_by"]) == ("available", "extension_dom")
    assert reading["byline"] == "Ines Falk"
    assert "safest name in town" in reading["content_text"]
    assert "Subscribe to keep reading" in reading["content_text"]
    assert site.requests == []


async def test_paywalled_page_fetched_by_the_server_fails_with_the_hint(user, run, site):
    url = "https://news.example.com/finance/regional-bank"
    site.add("news.example.com", "/finance/regional-bank", b"Subscribe", status=403)
    item, changes = user.article(url)
    user.push(*changes)

    assert await run.run(item) == "failed"

    reading = run.reading(item)
    assert reading["state"] == "failed"
    assert reading["error"] == f"The site did not allow the download. {HINT}"


@pytest.mark.parametrize(
    ("status", "body", "content_type", "message"),
    [
        (404, b"gone", "text/html", "The page could not be downloaded."),
        (410, b"gone", "text/html", "The page could not be downloaded."),
        (200, b"x" * 5_242_881, "text/html", "The page is too large to archive."),
        (200, b"<html><body><p>Too short.</p></body></html>", "text/html", "No article text"),
    ],
)
async def test_server_fetch_failure_fails_at_once_with_the_hint(
    user, run, site, status, body, content_type, message
):
    site.add("blog.example.com", "/post", body, content_type, status)
    item, changes = user.article("https://blog.example.com/post")
    user.push(*changes)

    assert await run.run(item) == "failed"

    reading = run.reading(item)
    assert reading["state"] == "failed"
    assert reading["error"].startswith(message) and reading["error"].endswith(HINT)


@pytest.mark.parametrize("failure", ["status_503", "network"])
async def test_temporary_fetch_failure_retries_then_fails_with_the_hint(
    stack, user, run, site, failure
):
    if failure == "network":
        site.fail("blog.example.com", "/post", httpx.ConnectError("down"))
    else:
        site.add("blog.example.com", "/post", b"busy", status=503)
    item, changes = user.article("https://blog.example.com/post")
    user.push(*changes)

    assert await run.run(item) == "queued"
    assert run.reading(item)["state"] == "preparing"
    job = stack.job(item, "archive")
    assert (job["state"], job["attempts"]) == ("queued", 1)

    stack.sql("update app_private.jobs set attempts = max_attempts - 1 where id = %s", job["id"])
    stack.make_visible("archive", job["msg_id"])
    assert await run.run(item) == "failed"
    reading = run.reading(item)
    assert reading["state"] == "failed" and reading["error"].endswith(HINT)


async def test_denied_hosts_are_refused_before_any_request(user, run, site):
    site.add("hibid.com", "/lot/1", fixture("static-article.html"))
    site.add("www.amazon.com", "/dp/1", fixture("static-article.html"))
    site.add("internal.example.com", "/post", fixture("static-article.html"))
    site.redirect("blog.example.com", "/short", "https://www.amazon.com/dp/1")
    urls = [
        "https://hibid.com/lot/1",
        "https://www.amazon.com/dp/1",
        "https://internal.example.com/post",
        "https://blog.example.com/short",
    ]
    for url in urls:
        item, changes = user.article(url)
        user.push(*changes)
        assert await run.run(item) == "failed"
        reading = run.reading(item)
        assert reading["state"] == "unsupported", url
        assert reading["error"]
    assert site.requests == ["blog.example.com/short"]


async def test_pdf_is_not_an_article(user, run, site):
    site.add("blog.example.com", "/paper.pdf", b"%PDF-1.7 ...", "application/pdf")
    item, changes = user.article("https://blog.example.com/paper.pdf")
    user.push(*changes)

    assert await run.run(item) == "failed"

    reading = run.reading(item)
    assert reading["state"] == "unsupported"
    assert reading["error"] == "This link is not a web page, so Saver cannot archive it."


async def test_bookmark_made_available_for_reading(stack, user, run, site):
    site.add("blog.example.com", "/news/harbor-bridge", fixture("static-article.html"))
    item, changes = user.article(BRIDGE, item_type="bookmark", captured_by="extension")
    user.push(*changes)
    assert stack.job(item, "archive")["state"] == "queued"

    assert await run.run(item) == "done"

    assert run.reading(item)["state"] == "available"
    assert stack.one("select type from public.items where id = %s", item)["type"] == "bookmark"


def page_with(*srcs: str) -> bytes:
    images = "".join(f'<img src="{src}" alt="picture {i}">' for i, src in enumerate(srcs))
    body = "<p>" + "A paragraph of plain text for the archive tests. " * 6 + "</p>"
    return f"<html><body><article>{body}{images}{body}</article></body></html>".encode()


async def snapshot_item(user, run, *srcs: str) -> str:
    item, changes = user.article("https://blog.example.com/gallery", captured_by="extension")
    await run.push_snapshot(item, changes, page_with(*srcs))
    return item


async def test_only_plain_raster_images_are_rehosted(user, run, site):
    png = image_bytes((1, 2, 3), (10, 10))
    host = "https://img.example.com"
    site.image("img.example.com", "/ok.png", png)
    site.image("img.example.com", "/same.png", png)
    site.image("img.example.com", "/jpeg-as-png.png", image_bytes((9, 9, 9), (12, 9), "JPEG"))
    site.image("img.example.com", "/dot.png", image_bytes((0, 0, 0), (1, 1)))
    site.image("img.example.com", "/garbage.png", b"not an image at all")
    site.image("img.example.com", "/page.png", b"<html>no</html>", "text/html")
    site.image("img.example.com", "/vector.svg", b"<svg><script>1</script></svg>", "image/svg+xml")
    site.image("img.example.com", "/gone.png", b"", "image/png")
    names = ["ok", "same", "jpeg-as-png", "dot", "garbage", "page", "vector", "gone", "nothing"]
    ext = {"vector": "svg"}
    item = await snapshot_item(
        user, run, *[f"{host}/{n}.{ext.get(n, 'png')}" for n in names], f"{host}/ok.png"
    )

    assert await run.run(item) == "done"

    html = await run.article_html(item)
    images = run.assets(item, "article_image")
    ids = ASSET_SRC.findall(html)
    # ok.png and same.png have the same bytes: one asset, two references; ok.png is used twice.
    assert len(images) == 2 and len(ids) == 4 and len(set(ids)) == 2
    assert {a["source_image_url"] for a in images} == {f"{host}/ok.png", f"{host}/jpeg-as-png.png"}
    assert {a["mime"] for a in images} == {"image/png", "image/jpeg"}
    assert "<img" in html and 'src="http' not in html and "svg" not in html


async def test_images_are_capped_at_fifty_and_ten_megabytes(user, run, site):
    count = 53
    for i in range(count):
        site.image("img.example.com", f"/{i}.png", image_bytes((i, 255 - i, 7), (4 + i % 5, 5)))
    item = await snapshot_item(
        user, run, *[f"https://img.example.com/{i}.png" for i in range(count)]
    )
    assert await run.run(item) == "done"
    assert len(run.assets(item, "article_image")) == 50
    assert len(ASSET_SRC.findall(await run.article_html(item))) == 50


async def test_image_size_limit_is_ten_megabytes(user, run, site):
    base = image_bytes((5, 5, 5), (6, 6))
    limit = 10 * 1024 * 1024
    site.image("img.example.com", "/at-limit.png", base + b"\0" * (limit - len(base)))
    site.image("img.example.com", "/over-limit.png", base + b"\0" * (limit + 1 - len(base)))
    item = await snapshot_item(
        user, run, "https://img.example.com/at-limit.png", "https://img.example.com/over-limit.png"
    )

    assert await run.run(item) == "done"

    [image] = run.assets(item, "article_image")
    assert image["source_image_url"].endswith("/at-limit.png") and image["bytes"] == limit


async def test_images_on_denied_and_private_hosts_are_never_requested(user, run, site):
    for host in ("hibid.com", "www.amazon.com", "internal.example.com"):
        site.image(host, "/x.png", image_bytes((8, 8, 8)))
    site.image("img.example.com", "/fine.png", image_bytes((7, 7, 7)))
    site.redirect("img.example.com", "/to-amazon.png", "https://www.amazon.com/x.png")
    item = await snapshot_item(
        user,
        run,
        "https://hibid.com/x.png",
        "https://www.amazon.com/x.png",
        "https://internal.example.com/x.png",
        "https://img.example.com/to-amazon.png",
        "https://img.example.com/fine.png",
        "http://img.example.com:8080/other-port.png",
        "ftp://img.example.com/fine.png",
    )

    assert await run.run(item) == "done"

    assert site.requests == ["img.example.com/to-amazon.png", "img.example.com/fine.png"]
    [image] = run.assets(item, "article_image")
    assert image["source_image_url"] == "https://img.example.com/fine.png"
    assert len(ASSET_SRC.findall(await run.article_html(item))) == 1


async def test_snapshot_is_sanitized_again(user, run, site):
    site.image("img.example.com", "/ok.png", image_bytes((4, 4, 4)))
    item, changes = user.article("https://blog.example.com/hostile", captured_by="extension")
    await run.push_snapshot(item, changes, fixture("hostile-snapshot.html"))

    assert await run.run(item) == "done"

    html = await run.article_html(item)
    for bad in (
        "<script",
        "onerror",
        "onclick",
        "onload",
        "javascript:",
        "data:",
        "<iframe",
        "<object",
        "<svg",
        "<form",
        "<style",
        "style=",
        "srcset",
        "evil.example.net",
        "saver-asset://forged",
        "svg text",
        "Send",
        "<input",
        "<noscript",
    ):
        assert bad not in html, bad
    assert "plain text that must survive the sanitizer" in html
    assert len(ASSET_SRC.findall(html)) == 1
    assert site.requests == ["img.example.com/ok.png"]
    assert run.reading(item)["byline"] == "Eve Mallory"


async def test_long_article_keeps_its_html_and_a_searchable_text_head(user, run):
    letters = itertools.product(string.ascii_lowercase, repeat=4)
    words = ["".join(w) for w in itertools.islice(letters, 100_000)]
    text = " ".join(words)
    page = f"<html><body><article><p>{text}</p></article></body></html>".encode()
    item, changes = user.article("https://blog.example.com/long", captured_by="extension")
    await run.push_snapshot(item, changes, page)

    assert await run.run(item) == "done"

    reading = run.reading(item)
    assert reading["word_count"] == len(words)
    assert len(reading["content_text"]) == CONTENT_TEXT_LIMIT
    [html] = run.assets(item, "article_html")
    assert html["bytes"] > CONTENT_TEXT_LIMIT


async def test_parser_crash_fails_the_job_with_the_hint(user, run, site, monkeypatch):
    def crash(raw, url):
        raise ValueError("the page broke the parser")

    monkeypatch.setattr("saver_worker.handlers.article.from_page", crash)
    site.add("blog.example.com", "/post", fixture("static-article.html"))
    item, changes = user.article("https://blog.example.com/post")
    user.push(*changes)

    assert await run.run(item) == "failed"

    reading = run.reading(item)
    assert reading["state"] == "failed" and reading["error"].endswith(HINT)
    assert "parser" not in reading["error"]


async def test_worker_loop_archives_a_snapshot_once_it_is_uploaded(
    stack, user, api, storage, site, run
):
    registry = Registry()
    registry.register("archive", make_handler(resolve=site.resolve, transport=site.transport()))
    worker = Worker(worker_config(stack), registry, api, storage)
    item, changes = user.article(
        "https://spa.example.com/posts/tiny-database", captured_by="extension"
    )
    data = fixture("spa-snapshot.html")
    asset_id, asset = user.new_asset(item, data, "snapshot", "text/html")
    user.push(*changes, asset)
    assert stack.job(item, "archive")["state"] == "waiting_for_input"
    assert run.reading(item)["state"] == "preparing"

    task = asyncio.create_task(worker.run())
    try:
        await asyncio.sleep(1.0)
        assert stack.job(item, "archive")["attempts"] == 0
        path = f"{user.id}/{hashlib.sha256(data).hexdigest()}"
        await storage.upload("originals", path, data, "text/html")
        assert user.mark_uploaded(asset_id)["status"] == "applied"
        for _ in range(100):
            if run.reading(item)["state"] == "available":
                break
            await asyncio.sleep(0.2)
    finally:
        worker.request_stop()
        await task

    assert run.reading(item)["state"] == "available"
    assert stack.job(item, "archive")["state"] == "done"
