"""Server fetch policy (docs/dev-plan/03, "Server fetch policy").

Python port of supabase/functions/fetch-url/policy.ts.
Shared cases: tools/fixtures/fetch-policy-cases.json.
Unlike fetch-url, `fetch` connects to the address it checked (no DNS rebinding window).
"""

from __future__ import annotations

import asyncio
import ipaddress
import socket
import string
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from urllib.parse import unquote, urljoin

import httpx

REASONS = (
    "invalid_url",
    "scheme",
    "port",
    "denied_host",
    "private_address",
    "dns_failed",
    "too_many_redirects",
    "upstream_status",
    "not_image",
    "not_html",
    "too_large",
    "timeout",
)

MAX_REDIRECTS = 3
SCHEMES = ("http", "https")
PORTS = (80, 443)
DEFAULT_PORT = {"http": 80, "https": 443}
DENIED_DOMAINS = (
    "hibid.com",
    "liveauctioneers.com",
    "proxibid.com",
    "bidsquare.com",
    "centralvaauctions.com",
    # BidWrangler and the houses on it (WP-10.11).
    "bidwrangler.com",
    "enlistedauctions.com",
    "wattsara.com",
    "circlecauction.com",
    "greenvalleyauctionsandmoving.com",
    "a.co",
    "amzn.to",
)
# Second-level labels of public suffixes such as co.uk and com.au.
SECOND_LEVEL = frozenset({"co", "com", "net", "org", "ne", "or", "ac", "gov", "edu"})
REDIRECT_STATUSES = frozenset({301, 302, 303, 307, 308})


class PolicyError(Exception):
    def __init__(self, reason: str, detail: str | None = None) -> None:
        super().__init__(f"{reason}: {detail}" if detail else reason)
        self.reason, self.detail = reason, detail


@dataclass(frozen=True)
class Limits:
    accept: tuple[str, ...]  # media type prefixes, lower case
    max_bytes: int
    timeout_s: float
    not_accepted: str = "not_image"


FETCH_URL = Limits(accept=("image/",), max_bytes=26_214_400, timeout_s=10.0)
ARCHIVE_HTML = Limits(
    accept=("text/html",), max_bytes=5_242_880, timeout_s=10.0, not_accepted="not_html"
)
ARCHIVE_IMAGE = Limits(accept=("image/",), max_bytes=10_485_760, timeout_s=10.0)
ARCHIVE_MAX_IMAGES = 50

Resolver = Callable[[str], Awaitable[list[str]]]


def is_denied_host(hostname: str) -> bool:
    """Listing hosts and their subdomains, including every amazon.<public suffix> site."""
    host = hostname.lower().removesuffix(".")
    if any(host == d or host.endswith("." + d) for d in DENIED_DOMAINS):
        return True
    labels = host.split(".")
    for i, label in enumerate(labels):
        rest = labels[i + 1 :]
        if label == "amazon" and (len(rest) == 1 or (len(rest) == 2 and rest[0] in SECOND_LEVEL)):
            return True
    return False


_V4_BLOCKED = [
    ipaddress.IPv4Network(n)
    for n in (
        "0.0.0.0/8",
        "10.0.0.0/8",
        "100.64.0.0/10",
        "127.0.0.0/8",
        "169.254.0.0/16",
        "172.16.0.0/12",
        "192.0.0.0/24",
        "192.0.2.0/24",
        "192.88.99.0/24",
        "192.168.0.0/16",
        "198.18.0.0/15",
        "198.51.100.0/24",
        "203.0.113.0/24",
        "224.0.0.0/4",
        "240.0.0.0/4",
    )
]


def _v4_public(v4: ipaddress.IPv4Address) -> bool:
    return not any(v4 in net for net in _V4_BLOCKED)


def is_public_address(address: str) -> bool:
    """True only for globally reachable unicast addresses (same rules as policy.ts)."""
    try:
        ip = ipaddress.ip_address(address.strip("[]").split("%", 1)[0])
    except ValueError:
        return False
    if isinstance(ip, ipaddress.IPv4Address):
        return _v4_public(ip)
    g = [int.from_bytes(ip.packed[i : i + 2]) for i in range(0, 16, 2)]
    tail = ipaddress.IPv4Address(ip.packed[12:])
    if g[:5] == [0] * 5 and g[5] == 0xFFFF:  # ::ffff:0:0/96
        return _v4_public(tail)
    if g[0] == 0x64 and g[1] == 0xFF9B and g[2:6] == [0] * 4:  # NAT64 64:ff9b::/96
        return _v4_public(tail)
    if g[0] == 0x2002:  # 6to4
        return _v4_public(ipaddress.IPv4Address(ip.packed[2:6]))
    if g[0] & 0xE000 != 0x2000:  # outside global unicast 2000::/3
        return False
    if g[0] == 0x2001 and g[1] in (0x0DB8, 0):  # documentation, Teredo
        return False
    return g[0] & 0xFFF0 != 0x3FF0  # documentation 3fff::/20


@dataclass(frozen=True)
class CheckedUrl:
    scheme: str
    host: str  # lower-case domain, dotted IPv4, or IPv6 without brackets
    port: int
    target: str  # path and query

    @property
    def is_ip(self) -> bool:
        try:
            ipaddress.ip_address(self.host)
        except ValueError:
            return False
        return True

    def authority(self, host: str | None = None) -> str:
        h = host or self.host
        if ":" in h:
            h = f"[{h}]"
        return h if self.port == DEFAULT_PORT[self.scheme] else f"{h}:{self.port}"

    def __str__(self) -> str:
        return f"{self.scheme}://{self.authority()}{self.target}"


_FORBIDDEN_HOST = set(" #%/:<>?@[\\]^|")
_HEX = set(string.hexdigits)


def _ipv4_number(part: str) -> int | None:
    if part[:2].lower() == "0x":
        digits = part[2:]
        return int(digits, 16) if digits == "" or set(digits) <= _HEX else None
    if len(part) > 1 and part[0] == "0":
        return int(part[1:], 8) if set(part[1:]) <= set("01234567") else None
    return int(part) if part.isascii() and part.isdigit() else None


def _ends_in_number(host: str) -> bool:
    parts = host.split(".")
    if parts[-1] == "" and len(parts) > 1:
        parts.pop()
    last = parts[-1]
    return (last != "" and last.isascii() and last.isdigit()) or (
        last[:2].lower() == "0x" and _ipv4_number(last) is not None
    )


def _parse_ipv4(host: str) -> str:
    """WHATWG IPv4 parser: 0x7f.0.0.1 and 2130706433 are 127.0.0.1."""
    parts = host.split(".")
    if parts[-1] == "" and len(parts) > 1:
        parts.pop()
    nums = [_ipv4_number(p) if p else None for p in parts]
    if len(parts) > 4 or any(n is None for n in nums):
        raise PolicyError("invalid_url", "bad IPv4 address")
    values = [n for n in nums if n is not None]
    if any(n > 255 for n in values[:-1]) or values[-1] >= 256 ** (5 - len(values)):
        raise PolicyError("invalid_url", "bad IPv4 address")
    number = values[-1]
    for i, n in enumerate(values[:-1]):
        number += n << (8 * (3 - i))
    return str(ipaddress.IPv4Address(number))


def _parse_host(raw: str) -> str:
    if raw.startswith("["):
        if not raw.endswith("]"):
            raise PolicyError("invalid_url")
        try:
            return str(ipaddress.IPv6Address(raw[1:-1]))
        except ValueError:
            raise PolicyError("invalid_url", "bad IPv6 address") from None
    host = unquote(raw)
    if not host or any(c in _FORBIDDEN_HOST or ord(c) < 0x21 or ord(c) == 0x7F for c in host):
        raise PolicyError("invalid_url")
    try:
        host = host.encode("idna").decode("ascii") if not host.isascii() else host
    except UnicodeError:
        raise PolicyError("invalid_url", "bad host name") from None
    host = host.lower()
    return _parse_ipv4(host) if _ends_in_number(host) else host


def check_url_shape(raw: str) -> CheckedUrl:
    """Checks scheme, credentials, port and the deny-list. Raises PolicyError."""
    url = raw.strip(" \t\n\r\f\v\x00")
    if not url or any(ord(c) <= 0x20 or ord(c) == 0x7F for c in url):
        raise PolicyError("invalid_url")
    scheme, sep, rest = url.partition(":")
    if (
        not sep
        or not scheme
        or not scheme[0].isascii()
        or not scheme[0].isalpha()
        or any(not (c.isascii() and (c.isalnum() or c in "+-.")) for c in scheme)
    ):
        raise PolicyError("invalid_url")
    scheme = scheme.lower()
    if scheme not in SCHEMES:
        raise PolicyError("scheme", scheme)
    if not rest.startswith("//"):
        raise PolicyError("invalid_url")
    rest = rest[2:]
    end = min((i for i in (rest.find(c) for c in "/?#") if i >= 0), default=len(rest))
    authority, tail = rest[:end], rest[end:]
    if "@" in authority or "\\" in authority:
        raise PolicyError("invalid_url")
    if authority.startswith("["):
        close = authority.find("]")
        host_part, port_part = authority[: close + 1], authority[close + 1 :]
        if close < 0 or (port_part and not port_part.startswith(":")):
            raise PolicyError("invalid_url")
        port_part = port_part[1:]
    else:
        host_part, _, port_part = authority.partition(":")
    if port_part and not (port_part.isascii() and port_part.isdigit()):
        raise PolicyError("invalid_url")
    port = int(port_part) if port_part else DEFAULT_PORT[scheme]
    if port > 65535:
        raise PolicyError("invalid_url")
    host = _parse_host(host_part)
    if port not in PORTS:
        raise PolicyError("port", str(port))
    target = tail.partition("#")[0]
    if not target.startswith("/"):
        target = "/" + target
    checked = CheckedUrl(scheme, host, port, target)
    if not checked.is_ip and is_denied_host(host):
        raise PolicyError("denied_host", host)
    return checked


async def system_resolver(host: str) -> list[str]:
    """Every A and AAAA address of host; [] when it has none."""
    try:
        infos = await asyncio.get_running_loop().getaddrinfo(host, None, type=socket.SOCK_STREAM)
    except socket.gaierror:
        return []
    return list(dict.fromkeys(str(info[4][0]).split("%", 1)[0] for info in infos))


async def check_url(raw: str, resolve: Resolver = system_resolver) -> tuple[CheckedUrl, list[str]]:
    """Full check, including every resolved address. Returns the URL and its addresses."""
    url = check_url_shape(raw)
    if url.is_ip:
        addresses = [url.host]
    else:
        name = url.host.removesuffix(".")
        try:
            addresses = await resolve(name)
        except Exception:
            # Fail closed: an unchecked address could be used.
            raise PolicyError("dns_failed", name) from None
        if not addresses:
            raise PolicyError("dns_failed", name)
    blocked = next((a for a in addresses if not is_public_address(a)), None)
    if blocked is not None:
        raise PolicyError("private_address", f"{url.host} -> {blocked}")
    return url, addresses


@dataclass(frozen=True)
class FetchResult:
    url: str  # after redirects
    status: int
    content_type: str | None
    body: bytes


async def _send(
    client: httpx.AsyncClient, url: CheckedUrl, addresses: list[str], headers: dict[str, str]
) -> httpx.Response:
    """GET pinned to a checked address; the Host header and TLS name stay the URL's host."""
    last: Exception | None = None
    for address in addresses:
        request = client.build_request(
            "GET",
            f"{url.scheme}://{url.authority(address)}{url.target}",
            headers={**headers, "Host": url.authority()},
            extensions={"sni_hostname": url.host}
            if url.scheme == "https" and not url.is_ip
            else {},
        )
        try:
            return await client.send(request, stream=True)
        except (httpx.ConnectError, httpx.ConnectTimeout) as e:
            last = e
    raise last or PolicyError("dns_failed", url.host)


async def fetch(
    raw: str,
    limits: Limits,
    *,
    resolve: Resolver = system_resolver,
    transport: httpx.AsyncBaseTransport | None = None,
    headers: dict[str, str] | None = None,
) -> FetchResult:
    """GET under the policy: every hop is checked, at most MAX_REDIRECTS redirects, and the type,
    size and total time limits apply. Raises PolicyError; network errors raise httpx errors."""
    # One client per fetch: a pooled connection pinned to one host must not serve another.
    client = httpx.AsyncClient(
        transport=transport,
        follow_redirects=False,
        trust_env=False,
        timeout=httpx.Timeout(limits.timeout_s),
    )
    try:
        async with asyncio.timeout(limits.timeout_s):
            return await _fetch(client, raw, limits, resolve, headers or {})
    except TimeoutError:
        raise PolicyError("timeout") from None
    except httpx.TimeoutException:
        raise PolicyError("timeout") from None
    finally:
        await client.aclose()


async def _fetch(
    client: httpx.AsyncClient,
    raw: str,
    limits: Limits,
    resolve: Resolver,
    headers: dict[str, str],
) -> FetchResult:
    current = raw
    for hop in range(MAX_REDIRECTS + 2):
        if hop > MAX_REDIRECTS:
            raise PolicyError("too_many_redirects")
        url, addresses = await check_url(current, resolve)
        response = await _send(client, url, addresses, headers)
        try:
            location = response.headers.get("location")
            if response.status_code in REDIRECT_STATUSES and location:
                current = urljoin(str(url), location)
                continue
            if not 200 <= response.status_code < 300:
                raise PolicyError("upstream_status", str(response.status_code))
            content_type = response.headers.get("content-type")
            mime = (content_type or "").split(";", 1)[0].strip().lower()
            if not any(mime.startswith(prefix) for prefix in limits.accept):
                raise PolicyError(limits.not_accepted, mime or "none")
            declared = response.headers.get("content-length", "")
            if declared.isdigit() and int(declared) > limits.max_bytes:
                raise PolicyError("too_large", declared)
            body = bytearray()
            async for chunk in response.aiter_bytes():
                body += chunk
                if len(body) > limits.max_bytes:
                    raise PolicyError("too_large")
            return FetchResult(str(url), response.status_code, content_type, bytes(body))
        finally:
            await response.aclose()
    raise AssertionError("unreachable")
