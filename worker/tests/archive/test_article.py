"""pytest:worker/archive: article HTML helpers and the failure mapping, without a stack."""

import pytest
from saver_worker.fetch_policy import PolicyError
from saver_worker.handlers import article as a
from saver_worker.handlers.archive import HINT, fetch_failure, inspect_image
from tests.archive.support import fixture, image_bytes


def test_sanitize_keeps_article_markup_and_removes_active_content():
    html = (
        '<h2 onclick="x()">Title</h2><p style="color:red">Text <em>and</em> <code>code</code></p>'
        '<table><tr><td colspan="2">cell</td></tr></table><ol start="3"><li>one</li></ol>'
        '<script>alert(1)</script><a href="javascript:x()">bad</a><a href="https://ok.example/">ok</a>'
        '<a href="mailto:a@b.example">mail</a><a href="ftp://old.example/f">ftp</a>'
    )
    clean = a.sanitize(html)
    assert "<h2>Title</h2>" in clean and "<em>and</em>" in clean and "<code>code</code>" in clean
    assert 'colspan="2"' in clean and 'start="3"' in clean
    assert 'href="https://ok.example/"' in clean and 'href="mailto:a@b.example"' in clean
    for gone in ("script", "style", "onclick", "javascript", "ftp:"):
        assert gone not in clean


def test_final_pass_allows_the_asset_scheme_on_image_src_only():
    root = a.fragment(
        '<p><img src="saver-asset://1b8f" alt="x"><a href="saver-asset://1b8f">link</a>'
        '<a href=" SAVER-ASSET://1b8f ">link</a></p>'
    )
    final = a.finalize(root)
    assert '<img src="saver-asset://1b8f" alt="x">' in final
    assert "href" not in final


def test_links_and_images_become_absolute_against_the_base():
    snapshot = (
        b'<html><head><base href="/posts/"></head><body><p>' + b"word " * 30 + b'</p><a href="two">'
        b'two</a><img src="pic.png"><img src="//cdn.example.com/a.png">'
        b'<a href="#top">top</a></body></html>'
    )
    article = a.from_snapshot(snapshot, "https://site.example.com/start/page")
    root = a.fragment(article.html)
    assert a.image_urls(root) == [
        "https://site.example.com/posts/pic.png",
        "https://cdn.example.com/a.png",
    ]
    assert 'href="https://site.example.com/posts/two"' in article.html
    assert "<a>top</a>" not in article.html and "top" in article.html


def test_snapshot_without_a_base_has_no_relative_image_urls():
    article = a.from_snapshot(b"<p>" + b"word " * 10 + b'</p><img src="/x.png">', None)
    assert a.image_urls(a.fragment(article.html)) == []


@pytest.mark.parametrize("raw", [b"", b"   \n", b"<html><head><title>x</title></head></html>"])
def test_snapshot_without_text_is_not_an_article(raw):
    assert a.from_snapshot(raw, "https://site.example.com/") is None


def test_snapshot_of_a_few_words_is_kept_but_a_page_of_a_few_words_is_not():
    short = b"<html><body><article><p>Just a short note.</p></article></body></html>"
    assert a.from_snapshot(short, None) is not None
    assert a.from_page(short, "https://site.example.com/note") is None


def nested(depth: int) -> bytes:
    return ("<div>" * depth + "one two three" + "</div>" * depth).encode()


def test_deeply_nested_snapshot_keeps_its_text_up_to_the_depth_limit():
    article = a.from_snapshot(nested(400), None)
    assert a.plain_text(a.fragment(article.html)) == "one two three"
    assert a.from_snapshot(nested(a.MAX_DEPTH + 1), None) is None


def test_byline_from_meta_collapses_spaces_and_has_a_limit():
    doc = b'<meta name="byline" content="  Ann \n  Lee "><p>some words in a snapshot</p>'
    assert a.from_snapshot(doc, None).byline == "Ann Lee"
    long = b'<meta name="author" content="' + b"x" * 500 + b'"><p>some words in a snapshot</p>'
    assert len(a.from_snapshot(long, None).byline) == a.BYLINE_LIMIT
    assert a.from_snapshot(b"<p>some words in a snapshot</p>", None).byline is None


def test_plain_text_has_one_line_per_block():
    root = a.fragment(
        "<h1>Head</h1><p>one  <b>two</b>\n three</p><ul><li>a</li><li>b</li></ul>"
        "<table><tr><td>x</td><td>y</td></tr></table><p>end<br>line</p>"
    )
    assert a.plain_text(root) == "Head\none two three\na\nb\nx y\nend\nline"
    assert a.word_count(a.plain_text(root)) == 10


def test_rewrite_removes_unhosted_images_and_empty_links():
    root = a.fragment(
        '<p><img src="https://x.example/a.png" alt="A" width="9"><img src="https://x.example/b.png">'
        '<a href="https://x.example/"><img src="https://x.example/c.png"></a><a href="https://y/">y</a></p>'
    )
    a.rewrite_images(root, {"https://x.example/a.png": "id-a"})
    assert (
        a.inner_html(root)
        == '<p><img src="saver-asset://id-a" alt="A"><a href="https://y/">y</a></p>'
    )


def test_server_extraction_of_a_fixture_page_has_no_page_furniture():
    article = a.from_page(fixture("static-article.html"), "https://blog.example.com/p")
    text = a.plain_text(a.fragment(article.html))
    assert article.byline == "Marta Quill"
    assert text.startswith("Why the harbor bridge took forty years")
    assert "Home" not in text and "Copyright" not in text and "dataLayer" not in text


def test_server_extraction_ignores_noscript_text():
    shell = fixture("spa-shell.html")
    assert a.from_page(shell, "https://spa.example.com/") is None


@pytest.mark.parametrize(
    ("reason", "detail", "retryable", "outcome"),
    [
        ("denied_host", "hibid.com", False, "unsupported"),
        ("not_html", "application/pdf", False, "unsupported"),
        ("scheme", "ftp", False, "unsupported"),
        ("port", "8080", False, "unsupported"),
        ("invalid_url", None, False, "unsupported"),
        ("private_address", "x -> 10.0.0.1", False, "unsupported"),
        ("too_large", None, False, None),
        ("too_many_redirects", None, False, None),
        ("upstream_status", "401", False, None),
        ("upstream_status", "403", False, None),
        ("upstream_status", "404", False, None),
        ("upstream_status", "410", False, None),
        ("upstream_status", "408", True, None),
        ("upstream_status", "429", True, None),
        ("upstream_status", "500", True, None),
        ("upstream_status", "503", True, None),
        ("timeout", None, True, None),
        ("dns_failed", "blog.example.com", True, None),
    ],
)
def test_fetch_failures_map_to_retry_and_outcome(reason, detail, retryable, outcome):
    error = fetch_failure(PolicyError(reason, detail))
    assert (error.retryable, error.outcome) == (retryable, outcome)
    if outcome is None:
        assert error.message.endswith(HINT)


def test_every_fetch_policy_reason_has_a_mapping():
    from saver_worker.fetch_policy import REASONS

    for reason in REASONS:
        error = fetch_failure(PolicyError(reason, "404" if reason == "upstream_status" else None))
        assert error.message


def test_inspect_image_accepts_raster_images_only():
    assert inspect_image(image_bytes((1, 2, 3), (7, 5))) == ("image/png", 7, 5)
    assert inspect_image(image_bytes((1, 2, 3), (7, 5), "JPEG")) == ("image/jpeg", 7, 5)
    assert inspect_image(image_bytes((1, 2, 3), (7, 5), "GIF")) == ("image/gif", 7, 5)
    assert inspect_image(image_bytes((1, 2, 3), (7, 5), "WEBP")) == ("image/webp", 7, 5)
    assert inspect_image(image_bytes((1, 2, 3), (7, 1))) is None
    assert inspect_image(image_bytes((1, 2, 3), (1, 1))) is None
    assert inspect_image(image_bytes((1, 2, 3), (7, 5), "BMP")) is None
    assert inspect_image(b"<svg xmlns='http://www.w3.org/2000/svg'/>") is None
    assert inspect_image(b"") is None
