// Server fetch policy (docs/dev-plan/03, "Server fetch policy").
// Shared cases: tools/fixtures/fetch-policy-cases.json.

export type Reason =
  | "invalid_url"
  | "scheme"
  | "port"
  | "denied_host"
  | "private_address"
  | "dns_failed"
  | "too_many_redirects"
  | "upstream_status"
  | "not_image"
  | "too_large"
  | "timeout";

export class PolicyError extends Error {
  constructor(readonly reason: Reason, detail?: string) {
    super(detail ? `${reason}: ${detail}` : reason);
  }
}

/** Returns the addresses for a host name and record type; [] when there are none. */
export type Resolver = (host: string, type: "A" | "AAAA") => Promise<string[]>;

export const MAX_REDIRECTS = 3;
const SCHEMES = new Set(["http:", "https:"]);
const PORTS = new Set([80, 443]);
const DENIED_DOMAINS = [
  "hibid.com",
  "liveauctioneers.com",
  "proxibid.com",
  "bidsquare.com",
  "centralvaauctions.com",
  // BidWrangler and the houses on it (WP-10.11).
  "bidwrangler.com",
  "enlistedauctions.com",
  "wattsara.com",
  "circlecauction.com",
  "greenvalleyauctionsandmoving.com",
  "a.co",
  "amzn.to",
];
// Second-level labels of public suffixes such as co.uk and com.au.
const SECOND_LEVEL = new Set([
  "co",
  "com",
  "net",
  "org",
  "ne",
  "or",
  "ac",
  "gov",
  "edu",
]);

/** Listing hosts and their subdomains, including every amazon.<public suffix> site. */
export function isDeniedHost(hostname: string): boolean {
  const host = hostname.toLowerCase().replace(/\.$/, "");
  if (DENIED_DOMAINS.some((d) => host === d || host.endsWith("." + d))) {
    return true;
  }
  const labels = host.split(".");
  return labels.some((label, i) => {
    if (label !== "amazon") return false;
    const rest = labels.slice(i + 1);
    return rest.length === 1 ||
      (rest.length === 2 && SECOND_LEVEL.has(rest[0]));
  });
}

const V4_BLOCKED: [number, number][] = ([
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.88.99.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
] as [string, number][]).map(([a, bits]) => [parseIPv4(a)!, bits]);

export function parseIPv4(s: string): number | null {
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(s);
  if (!m) return null;
  const parts = m.slice(1).map(Number);
  if (parts.some((p) => p > 255)) return null;
  return ((parts[0] << 24) | (parts[1] << 16) | (parts[2] << 8) | parts[3]) >>>
    0;
}

/** Eight 16-bit groups, or null. Accepts "::" and a dotted IPv4 tail. */
export function parseIPv6(input: string): number[] | null {
  let s = input.replace(/^\[|\]$/g, "").toLowerCase();
  const zone = s.indexOf("%");
  if (zone >= 0) s = s.slice(0, zone);
  const tail = /:(\d+\.\d+\.\d+\.\d+)$/.exec(s);
  if (tail) {
    const v4 = parseIPv4(tail[1]);
    if (v4 === null) return null;
    s = s.slice(0, tail.index + 1) +
      ((v4 >>> 16).toString(16) + ":" + (v4 & 0xffff).toString(16));
  }
  const halves = s.split("::");
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(":") : [];
  const rest = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  const missing = 8 - head.length - rest.length;
  if (halves.length === 1 ? missing !== 0 : missing < 1) return null;
  const groups = [
    ...head,
    ...Array(halves.length === 2 ? missing : 0).fill("0"),
    ...rest,
  ];
  if (groups.some((g) => !/^[0-9a-f]{1,4}$/.test(g))) return null;
  return groups.map((g) => parseInt(g, 16));
}

function v4Public(v4: number): boolean {
  return !V4_BLOCKED.some(([net, bits]) =>
    (v4 >>> (32 - bits)) === (net >>> (32 - bits))
  );
}

function embeddedV4(hi: number, lo: number): number {
  return ((hi << 16) | lo) >>> 0;
}

/** True only for globally reachable unicast addresses. */
export function isPublicAddress(address: string): boolean {
  const v4 = parseIPv4(address);
  if (v4 !== null) return v4Public(v4);
  const g = parseIPv6(address);
  if (!g) return false;
  const zeros = (n: number) => g.slice(0, n).every((x) => x === 0);
  if (zeros(5) && g[5] === 0xffff) return v4Public(embeddedV4(g[6], g[7])); // ::ffff:0:0/96
  if (g[0] === 0x64 && g[1] === 0xff9b && g.slice(2, 6).every((x) => x === 0)) {
    return v4Public(embeddedV4(g[6], g[7])); // NAT64 64:ff9b::/96
  }
  if (g[0] === 0x2002) return v4Public(embeddedV4(g[1], g[2])); // 6to4
  if ((g[0] & 0xe000) !== 0x2000) return false; // outside global unicast 2000::/3
  if (g[0] === 0x2001 && (g[1] === 0x0db8 || g[1] === 0)) return false; // documentation, Teredo
  if ((g[0] & 0xfff0) === 0x3ff0) return false; // documentation 3fff::/20
  return true;
}

/**
 * What a caller may read. `listingHosts`: link-preview reads product and auction pages for their
 * page metadata only (WP-10.39; 05-listing-refresh.md); every other caller is refused them.
 */
export interface PolicyOptions {
  listingHosts?: boolean;
}

/** Checks scheme, credentials, port and the deny-list. Throws PolicyError. */
export function checkUrlShape(
  raw: string | URL,
  options: PolicyOptions = {},
): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new PolicyError("invalid_url");
  }
  if (!SCHEMES.has(url.protocol)) throw new PolicyError("scheme", url.protocol);
  if (url.username || url.password || !url.hostname) {
    throw new PolicyError("invalid_url");
  }
  const port = url.port
    ? Number(url.port)
    : url.protocol === "https:"
    ? 443
    : 80;
  if (!PORTS.has(port)) throw new PolicyError("port", String(port));
  if (!options.listingHosts && isDeniedHost(url.hostname)) {
    throw new PolicyError("denied_host", url.hostname);
  }
  return url;
}

/** Full check, including every resolved address. Returns the parsed URL and its addresses. */
export async function checkUrl(
  raw: string | URL,
  resolve: Resolver,
  options: PolicyOptions = {},
): Promise<{ url: URL; addresses: string[] }> {
  const url = checkUrlShape(raw, options);
  const host = url.hostname.replace(/^\[|\]$/g, "");
  let addresses: string[];
  if (parseIPv4(host) !== null || host.includes(":")) {
    addresses = [host];
  } else {
    const name = host.replace(/\.$/, "");
    try {
      const [a, aaaa] = await Promise.all([
        resolve(name, "A"),
        resolve(name, "AAAA"),
      ]);
      addresses = [...a, ...aaaa];
    } catch {
      throw new PolicyError("dns_failed", name); // fail closed: an unchecked family could connect
    }
    if (addresses.length === 0) throw new PolicyError("dns_failed", name);
  }
  const blocked = addresses.find((a) => !isPublicAddress(a));
  if (blocked) {
    throw new PolicyError("private_address", `${host} -> ${blocked}`);
  }
  return { url, addresses };
}

/** Deno.resolveDns, with "no records" as []. */
export const denoResolver: Resolver = async (host, type) => {
  try {
    return await Deno.resolveDns(host, type);
  } catch (e) {
    if (e instanceof Deno.errors.NotFound) return [];
    throw e;
  }
};
