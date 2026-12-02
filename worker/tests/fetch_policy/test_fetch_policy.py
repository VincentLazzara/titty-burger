"""pytest:worker/fetch_policy: the cases in tools/fixtures/fetch-policy-cases.json."""

import asyncio
import json
from pathlib import Path

import httpx
import pytest
from saver_worker import fetch_policy as fp

FIXTURE = json.loads(
    (Path(__file__).parents[3] / "tools/fixtures/fetch-policy-cases.json").read_text()
)
DNS: dict[str, list[str]] = FIXTURE["dns"]
LIMITS = {
    "fetch_url": fp.FETCH_URL,
    "archive": fp.ARCHIVE_HTML,
    "archive_image": fp.ARCHIVE_IMAGE,
}

pytestmark = pytest.mark.anyio


async def resolve(host: str) -> list[str]:
    return DNS.get(host, [])


async def reason_of(coro) -> str:
    try:
        await coro
    except fp.PolicyError as e:
        assert e.reason in FIXTURE["reasons"], e.reason
        return e.reason
    return "allow"


def expected(case: dict) -> str:
    return "allow" if case["expect"] == "allow" else case["reason"]


def requested_url(request: httpx.Request) -> str:
    """Requested URL. The connection goes to a pinned address; Host keeps the name."""
    return f"{request.url.scheme}://{request.headers['host']}{request.url.raw_path.decode()}"


def ids(cases: list[dict]) -> list[str]:
    return [c["id"] for c in cases]


def test_limits_match_the_fixture():
    limits = FIXTURE["limits"]
    assert fp.REASONS == tuple(FIXTURE["reasons"])
    assert fp.MAX_REDIRECTS == limits["max_redirects"]
    assert list(fp.SCHEMES) == limits["schemes"]
    assert list(fp.PORTS) == limits["ports"]
    assert fp.FETCH_URL.max_bytes == limits["fetch_url"]["max_bytes"]
    assert fp.FETCH_URL.timeout_s * 1000 == limits["fetch_url"]["timeout_ms"]
    assert fp.FETCH_URL.accept == (limits["fetch_url"]["mime_prefix"],)
    assert fp.ARCHIVE_HTML.max_bytes == limits["archive"]["html_max_bytes"]
    assert fp.ARCHIVE_IMAGE.max_bytes == limits["archive"]["image_max_bytes"]
    assert fp.ARCHIVE_MAX_IMAGES == limits["archive"]["max_images"]


@pytest.mark.parametrize("case", FIXTURE["url_cases"], ids=ids(FIXTURE["url_cases"]))
async def test_url_cases(case):
    assert await reason_of(fp.check_url(case["url"], resolve)) == expected(case)


@pytest.mark.parametrize("case", FIXTURE["redirect_cases"], ids=ids(FIXTURE["redirect_cases"]))
async def test_redirect_cases_check_every_hop(case):
    requested: list[httpx.Request] = []

    def handler(request: httpx.Request) -> httpx.Response:
        hop = len(requested)
        requested.append(request)
        if hop < len(case["redirects"]):
            return httpx.Response(302, headers={"location": case["redirects"][hop]})
        return httpx.Response(200, headers={"content-type": "image/png"}, content=b"\x89PNG")

    result: list[fp.FetchResult] = []

    async def run():
        result.append(
            await fp.fetch(
                case["url"], fp.FETCH_URL, resolve=resolve, transport=httpx.MockTransport(handler)
            )
        )

    assert await reason_of(run()) == expected(case)
    if case["expect"] == "allow":
        assert result[0].url == case["final_url"]
    assert len(requested) <= fp.MAX_REDIRECTS + 1
    for request in requested:
        url = requested_url(request)
        checked, addresses = await fp.check_url(url, resolve)
        # The connection went to an address the check accepted.
        assert request.url.host in addresses, url
        if checked.scheme == "https":
            assert request.extensions["sni_hostname"] == checked.host


class Body(httpx.AsyncByteStream):
    def __init__(self, size: int, stall: bool) -> None:
        self.size, self.stall = size, stall

    async def __aiter__(self):
        sent, chunk = 0, 1024 * 1024
        while sent < self.size:
            n = min(chunk, self.size - sent)
            sent += n
            yield bytes(n)
        if self.stall:
            await asyncio.Event().wait()


@pytest.mark.parametrize("case", FIXTURE["response_cases"], ids=ids(FIXTURE["response_cases"]))
async def test_response_cases(case):
    stall = case.get("stall")

    async def handler(request: httpx.Request) -> httpx.Response:
        if stall == "headers":
            await asyncio.Event().wait()
        headers = {}
        if case["content_type"]:
            headers["content-type"] = case["content_type"]
        if "content_length" in case:
            headers["content-length"] = str(case["content_length"])
        stream = Body(case["body_bytes"], stall == "body") if case["status"] == 200 else None
        return httpx.Response(
            case["status"], headers=headers, stream=stream or httpx.ByteStream(b"")
        )

    limits = LIMITS[case["consumer"]]
    if stall:
        limits = fp.Limits(limits.accept, limits.max_bytes, 0.2, limits.not_accepted)
    got: list[fp.FetchResult] = []

    async def run():
        got.append(
            await fp.fetch(
                "https://images.example.com/a",
                limits,
                resolve=resolve,
                transport=httpx.MockTransport(handler),
            )
        )

    assert await reason_of(run()) == expected(case)
    if case["expect"] == "allow":
        assert len(got[0].body) == case["body_bytes"]


async def test_dns_errors_fail_closed():
    async def broken(host: str) -> list[str]:
        raise OSError("resolver down")

    assert await reason_of(fp.check_url("https://images.example.com/a", broken)) == "dns_failed"


async def test_connects_to_the_next_checked_address_when_one_is_down():
    seen: list[str] = []

    def handler(request: httpx.Request) -> httpx.Response:
        seen.append(request.url.host)
        if len(seen) == 1:
            raise httpx.ConnectError("refused")
        return httpx.Response(200, headers={"content-type": "image/webp"}, content=b"x")

    result = await fp.fetch(
        "https://cdn.example.org/a.webp",
        fp.FETCH_URL,
        resolve=resolve,
        transport=httpx.MockTransport(handler),
    )
    assert seen == DNS["cdn.example.org"]
    assert result.body == b"x"


@pytest.mark.parametrize(
    ("url", "normalized"),
    [
        ("HTTPS://Images.Example.COM:443/a.jpg?x=1#frag", "https://images.example.com/a.jpg?x=1"),
        ("http://images.example.com:443/a", "http://images.example.com:443/a"),
        ("https://images.example.com", "https://images.example.com/"),
        ("http://0x5d.0xb8.0xd7.0x0e/a", "http://93.184.215.14/a"),
        ("http://[2606:4700:0::6810:84e5]/a", "http://[2606:4700::6810:84e5]/a"),
    ],
)
def test_url_normalization(url, normalized):
    assert str(fp.check_url_shape(url)) == normalized
