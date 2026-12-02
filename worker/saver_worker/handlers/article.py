"""Article HTML for the archive handler: extraction, sanitizing, plain text and image references.

Everything here is synchronous and free of I/O, so tests can run it without a network. The stored
`article_html` is a sanitized fragment (docs/dev-plan/03, "Archive output"). Its images are
`<img src="saver-asset://<asset_id>" alt="...">`: an `article_image` asset of the same item.
"""

from __future__ import annotations

import re
from dataclasses import dataclass
from html import escape
from urllib.parse import urljoin, urlsplit

import lxml.html
import nh3
import trafilatura
from lxml import etree
from lxml.etree import ParserError

ASSET_SCHEME = "saver-asset"
WEB_SCHEMES = frozenset({"http", "https"})
LINK_SCHEMES = WEB_SCHEMES | {"mailto"}

ALLOWED_TAGS = frozenset(
    "a abbr article aside b blockquote br caption cite code col colgroup dd del details div dl dt "
    "em figcaption figure h1 h2 h3 h4 h5 h6 hr i img ins kbd li mark ol p pre q s samp section "
    "small span strong sub summary sup table tbody td tfoot th thead time tr u ul wbr".split()
)
ALLOWED_ATTRIBUTES = {
    "a": {"href"},
    "img": {"src", "alt"},
    "ol": {"start"},
    "td": {"colspan", "rowspan"},
    "th": {"colspan", "rowspan", "scope"},
    "time": {"datetime"},
}
# Removed together with their content: scripts, styles, the document title and embedded objects.
DROPPED_WITH_CONTENT = frozenset(
    "script style title noscript template svg math iframe object embed canvas audio video select "
    "textarea form button".split()
)
BLOCK_TAGS = frozenset(
    "address article aside blockquote br caption dd details div dl dt figcaption figure h1 h2 h3 "
    "h4 h5 h6 hr li ol p pre section summary table tr ul".split()
)
CELL_TAGS = frozenset({"td", "th"})
MIN_PAGE_WORDS = 25
# lxml cuts a document at 255 levels unless huge_tree is set. Real articles stay far below this.
MAX_DEPTH = 512
BYLINE_LIMIT = 200
BYLINE_META = ("author", "byline")
_SPACE = re.compile(r"\s+")


@dataclass(frozen=True)
class Article:
    """Sanitized content before images are rehosted. `html` has absolute links and image URLs."""

    html: str
    byline: str | None


def _asset_only_on_images(tag: str, attr: str, value: str) -> str | None:
    is_asset = value.strip().lower().startswith(f"{ASSET_SCHEME}:")
    return None if is_asset and not (tag == "img" and attr == "src") else value


def _clean(html: str, *, assets: bool = False) -> str:
    return nh3.clean(
        html,
        tags=set(ALLOWED_TAGS),
        attributes={tag: set(attrs) for tag, attrs in ALLOWED_ATTRIBUTES.items()},
        url_schemes=set(LINK_SCHEMES | {ASSET_SCHEME}) if assets else set(LINK_SCHEMES),
        clean_content_tags=set(DROPPED_WITH_CONTENT),
        link_rel="noopener noreferrer",
        attribute_filter=_asset_only_on_images if assets else None,
    )


def sanitize(html: str) -> str:
    """Allow-list sanitizer for page content. It runs for server extraction and for Firefox
    snapshots alike, because clients cannot vouch for the bytes they uploaded."""
    return _clean(html)


def _parser() -> lxml.html.HTMLParser:
    return lxml.html.HTMLParser(huge_tree=True)


def fragment(html: str) -> lxml.html.HtmlElement:
    return lxml.html.fragment_fromstring(html, create_parent="div", parser=_parser())


def _too_deep(doc: lxml.html.HtmlElement) -> bool:
    depth = 0
    for event, _ in etree.iterwalk(doc, events=("start", "end")):
        depth += 1 if event == "start" else -1
        if depth > MAX_DEPTH:
            return True
    return False


def inner_html(element: lxml.html.HtmlElement) -> str:
    parts = [escape(element.text or "", quote=False)]
    parts += [lxml.html.tostring(child, encoding="unicode", method="html") for child in element]
    return "".join(parts)


def clean_byline(value: str | None) -> str | None:
    text = " ".join((value or "").split())[:BYLINE_LIMIT].strip()
    return text or None


def _meta(doc: lxml.html.HtmlElement, names: tuple[str, ...]) -> str | None:
    for name in names:
        for meta in doc.iter("meta"):
            if (meta.get("name") or "").lower() == name and clean_byline(meta.get("content")):
                return clean_byline(meta.get("content"))
    return None


def _base_url(doc: lxml.html.HtmlElement, page_url: str | None) -> str | None:
    base = next((b.get("href") for b in doc.iter("base") if b.get("href")), None)
    if base and page_url:
        return urljoin(page_url, base.strip())
    return (base or page_url or "").strip() or None


def _absolute_links(root: lxml.html.HtmlElement, base: str | None) -> None:
    for el in list(root.iter("a", "img")):
        attr = "href" if el.tag == "a" else "src"
        value = (el.get(attr) or "").strip()
        if not value:
            el.attrib.pop(attr, None)
            continue
        value = urljoin(base, value) if base else value
        allowed = LINK_SCHEMES if el.tag == "a" else WEB_SCHEMES
        if urlsplit(value).scheme.lower() in allowed:
            el.set(attr, value)
        else:
            el.attrib.pop(attr, None)
    for link in list(root.iter("a")):
        if link.get("href") is None:
            link.drop_tag()


def _article(html: str, byline: str | None, base: str | None, min_words: int) -> Article | None:
    cleaned = sanitize(html)
    if not cleaned.strip():
        return None
    root = fragment(cleaned)
    _absolute_links(root, base)
    if word_count(plain_text(root)) < min_words:
        return None
    return Article(inner_html(root), byline)


def from_snapshot(raw: bytes, source_url: str | None) -> Article | None:
    """A Firefox snapshot: Readability HTML as a fragment or a document. The byline comes from
    `<meta name="author">` or `<meta name="byline">`. None when it holds no text."""
    html = raw.decode("utf-8", errors="replace")
    try:
        doc = lxml.html.document_fromstring(html, parser=_parser())
    except ParserError:
        return None
    if _too_deep(doc):
        return None
    return _article(html, _meta(doc, BYLINE_META), _base_url(doc, source_url), 1)


def from_page(raw: bytes, url: str) -> Article | None:
    """Server extraction with trafilatura. None when it finds no article text (fewer than
    MIN_PAGE_WORDS words, as on the empty shell of a single-page app)."""
    tree = trafilatura.load_html(raw)
    if tree is None:
        return None
    for noscript in list(tree.iter("noscript")):
        noscript.drop_tree()
    extracted = trafilatura.extract(
        tree,
        url=url,
        output_format="html",
        with_metadata=True,
        include_images=True,
        include_formatting=True,
        include_links=True,
        include_tables=True,
        include_comments=False,
    )
    if not extracted:
        return None
    try:
        doc = lxml.html.document_fromstring(extracted)
    except ParserError:
        return None
    body = doc.find("body")
    if body is None:
        return None
    return _article(inner_html(body), _meta(doc, BYLINE_META), url, MIN_PAGE_WORDS)


def plain_text(root: lxml.html.HtmlElement) -> str:
    """Text of the article: one line per block, single spaces inside lines."""
    parts: list[str] = []

    def add(text: str | None) -> None:
        parts.append(_SPACE.sub(" ", text or ""))

    for event, el in etree.iterwalk(root, events=("start", "end")):
        block = el.tag in BLOCK_TAGS
        if event == "start":
            parts.append("\n" if block else "")
            add(el.text)
        else:
            parts.append("\n" if block else " " if el.tag in CELL_TAGS else "")
            if el is not root:
                add(el.tail)
    lines = (line.strip() for line in "".join(parts).split("\n"))
    return "\n".join(line for line in lines if line)


def word_count(text: str) -> int:
    return len(text.split())


def image_urls(root: lxml.html.HtmlElement) -> list[str]:
    """Distinct image URLs in document order."""
    return list(dict.fromkeys(img.get("src") for img in root.iter("img") if img.get("src")))


def rewrite_images(root: lxml.html.HtmlElement, assets: dict[str, str]) -> None:
    """Points each image at its asset (`url` -> `asset_id`). An image that was not rehosted is
    removed, so the stored article never loads from the network and never shows another image."""
    for img in list(root.iter("img")):
        asset_id = assets.get(img.get("src") or "")
        if asset_id is None:
            img.drop_tree()
            continue
        alt = img.get("alt")
        img.attrib.clear()
        img.set("src", f"{ASSET_SCHEME}://{asset_id}")
        if alt:
            img.set("alt", alt)
    for link in list(root.iter("a")):
        if len(link) == 0 and not (link.text or "").strip():
            link.drop_tree()


def finalize(root: lxml.html.HtmlElement) -> str:
    """The stored `article_html`. A last sanitizer pass allows the asset scheme on image `src`
    only."""
    return _clean(inner_html(root), assets=True)
