// BidWrangler lot pages: bidwrangler.com and the houses' own sites on the platform
// (bid.enlistedauctions.com, bid.wattsara.com, bid.circlecauction.com, …; user 2026-11-07). A lot
// URL is /ui/auctions/<auction id>/<lot id> on any host, so the adapter claims that path on hosts
// outside its domain list too. The app renders in the browser; the server HTML still holds:
// - JSON-LD Product: name, one image, offers.price and offers.validThrough (the lot's end, with an
//   offset). offers.price is the high bid, or the start amount while nobody has bid, so capture
//   reads it as the current bid and the first check corrects it.
// - `window.bwCompany = {...};`: the house (`name`) and its brand colors (`branding_v2.primary`,
//   the color of the house's logo and buttons).
// - <title> "<lot> | <auction> | <house>".
// A shown page also has the gallery: CDN images whose base64 path names `item_images/`.
// The unattended check reads the public JSON at /api/items/<lot id> (no sign-in): status, high bid,
// bid count, end time and images.

import {
  missingFields,
  type AuctionInfo,
  type ListingResult,
  type Money,
  type ParseOptions,
} from './listing';
import { currencyCode, parseAmount } from './money';
import { AdapterError, fetchText, type Fetcher, type SiteAdapter } from './site';
import { absoluteUrl, clean, readJsonLd, typesOf, type Thing } from './structured';

const ID = 'bidwrangler';
const MAX_IMAGES = 40;
const LOT_PATH = /^\/ui\/auctions\/(\d+)\/(\d+)\/?$/;

export function lotFromUrl(url: URL): { auction: string; lot: string } | null {
  const m = LOT_PATH.exec(url.pathname);
  return m ? { auction: m[1], lot: m[2] } : null;
}

function isoSeconds(ms: number): string {
  return new Date(Math.floor(ms / 1000) * 1000).toISOString().replace('.000Z', 'Z');
}

/** A time with Z or an offset; null otherwise. */
function isoZoned(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const s = raw.trim();
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})$/.test(s))
    return null;
  const ms = Date.parse(s);
  return Number.isFinite(ms) ? isoSeconds(ms) : null;
}

/** `#rrggbb` in lower case, else null. */
export function hexColor(raw: unknown): string | null {
  const s = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  const m = /^#?([0-9a-f]{6}|[0-9a-f]{3})$/.exec(s);
  if (!m) return null;
  const h = m[1].length === 3 ? [...m[1]].map((c) => c + c).join('') : m[1];
  return `#${h}`;
}

function amount(raw: unknown, currency: string | null): Money | null {
  const n = typeof raw === 'number' ? raw : typeof raw === 'string' ? parseAmount(raw) : null;
  return n !== null && Number.isFinite(n) && n >= 0 ? { amount: n, currency } : null;
}

type Company = { name: string | null; color: string | null };

/** `window.bwCompany` from the page's inline script. */
function company(doc: Document): Company {
  for (const s of Array.from(doc.querySelectorAll('script:not([src])'))) {
    const src = s.textContent ?? '';
    const at = src.indexOf('window.bwCompany =');
    if (at < 0) continue;
    const start = src.indexOf('{', at);
    const end = src.indexOf('};', start);
    if (start < 0 || end < 0) continue;
    try {
      const c = JSON.parse(src.slice(start, end + 1)) as Thing;
      const branding = (c.branding_v2 ?? {}) as Thing;
      return {
        name: clean(c.name),
        color: hexColor(branding.primary) ?? hexColor(c.admin_panel_local_primary_color) ?? null,
      };
    } catch {
      continue;
    }
  }
  return { name: null, color: null };
}

/** A CDN image's storage key and resized width (base64 JSON before the query), else null. An
 * image without a resize edit is the original, the largest copy there is. */
function cdnImage(src: string): { key: string; w: number } | null {
  try {
    const u = new URL(src);
    const part = u.pathname.split('/').pop() ?? '';
    const json = JSON.parse(atob(part.replace(/-/g, '+').replace(/_/g, '/'))) as Thing;
    const key = typeof json.key === 'string' ? json.key : null;
    if (!key || !key.startsWith('item_images/')) return null;
    const resize = ((json.edits ?? {}) as Thing).resize as Thing | undefined;
    const w = typeof resize?.w === 'number' ? resize.w : resize ? 0 : Number.POSITIVE_INFINITY;
    return { key, w };
  } catch {
    return null;
  }
}

/** The lot's images in the order first named (JSON-LD, og:image, the shown gallery), once per
 * storage key: when one image comes in several sizes, its largest copy takes the place of the
 * first (WP-10.11: a resized JSON-LD copy must not win over a larger gallery copy). */
function images(doc: Document, node: Thing | null, base: string): string[] {
  const out: { src: string; key: string | null; w: number }[] = [];
  const add = (raw: unknown, shownWidth = 0) => {
    const abs = absoluteUrl(raw, base);
    if (!abs) return;
    const cdn = cdnImage(abs);
    const w = Math.max(shownWidth, cdn?.w ?? 0);
    const same = out.find((x) => x.src === abs || (cdn && x.key === cdn.key));
    if (!same) out.push({ src: abs, key: cdn?.key ?? null, w });
    else if (same.src === abs) same.w = Math.max(same.w, w);
    else if (w > same.w) Object.assign(same, { src: abs, w });
  };
  const img = node?.image;
  for (const i of Array.isArray(img) ? img : [img])
    add(typeof i === 'object' && i ? (i as Thing).url : i);
  add(doc.querySelector('meta[property="og:image"]')?.getAttribute('content'));
  // The shown gallery, largest copy first per image.
  const shown = Array.from(doc.querySelectorAll('img[src]'))
    .map((el) => ({
      src: absoluteUrl(el.getAttribute('src'), base),
      w: (el as HTMLImageElement).naturalWidth || 0,
    }))
    .filter((x): x is { src: string; w: number } => Boolean(x.src && cdnImage(x.src)))
    .sort((a, b) => b.w - a.w);
  for (const x of shown) add(x.src, x.w);
  return out.slice(0, MAX_IMAGES).map((x) => x.src);
}

function product(doc: Document): Thing | null {
  return readJsonLd(doc).all.find((n) => typesOf(n).includes('Product')) ?? null;
}

function offer(node: Thing | null): Thing | null {
  const o = node?.offers;
  const first = Array.isArray(o) ? o[0] : o;
  return first && typeof first === 'object' ? (first as Thing) : null;
}

function statusAt(endIso: string | null, now: number): AuctionInfo['status'] {
  const end = endIso ? Date.parse(endIso) : NaN;
  return Number.isFinite(end) ? (now >= end ? 'closed' : 'open') : null;
}

function result(
  url: string,
  lotId: string | null,
  title: string | null,
  imgs: string[],
  auction: AuctionInfo,
): ListingResult {
  const r: Omit<ListingResult, 'missing'> = {
    site: ID,
    kind: 'auction',
    url,
    listing_id: lotId,
    title,
    images: imgs,
    price: null,
    shop: null,
    condition: null,
    variant: null,
    category: null,
    auction,
    source: `adapter:${ID}`,
  };
  return { ...r, missing: missingFields(r) };
}

export function parse(doc: Document, url: string, opts: ParseOptions = {}): ListingResult {
  const now = (opts.now ?? new Date()).getTime();
  const u = new URL(url);
  const ids = lotFromUrl(u);
  const node = product(doc);
  const o = offer(node);
  const currency = currencyCode(o?.priceCurrency);
  const house = company(doc);
  // "<lot> | <auction> | <house>"
  const parts = (clean(doc.title) ?? '').split(' | ').map((p) => p.trim());
  const auctionTitle = parts.length >= 3 ? clean(parts.slice(1, -1).join(' | ')) : null;
  const ends = isoZoned(o?.validThrough);
  const availability = clean(o?.availability) ?? '';
  const status = /SoldOut|Discontinued|OutOfStock/i.test(availability)
    ? 'closed'
    : statusAt(ends, now);
  const auction: AuctionInfo = {
    kind: null,
    house: house.name ?? (parts.length >= 3 ? clean(parts[parts.length - 1]) : null),
    house_color: house.color,
    auction_title: auctionTitle,
    lot_number: null,
    starts_at: null,
    ends_at: ends,
    tz_assumed: false,
    current_bid: amount(o?.price, currency),
    starting_bid: null,
    bid_count: null,
    estimate_low: null,
    estimate_high: null,
    buyers_premium_pct: null,
    pickup_location: null,
    status,
    parent_url: ids ? `${u.origin}/ui/auctions/${ids.auction}` : null,
  };
  return result(
    url,
    ids?.lot ?? null,
    clean(node?.name) ?? (parts.length ? clean(parts[0]) : null),
    images(doc, node, url),
    auction,
  );
}

const CLOSED = /^(sold|unsold|closed|passed|ended|no_sale|withdrawn)$/;

/** A lot from /api/items/<id>. */
export function fromApi(json: Thing, url: string, opts: ParseOptions = {}): ListingResult {
  const now = (opts.now ?? new Date()).getTime();
  const u = new URL(url);
  const ids = lotFromUrl(u);
  const currency = currencyCode(json.currency_name);
  const state = (json.api_bidding_state ?? {}) as Thing;
  const high = (state.high ?? null) as Thing | null;
  const bids = typeof state.accepted_bid_count === 'number' ? state.accepted_bid_count : null;
  const config = (json.bidding_configuration ?? {}) as Thing;
  const ends = isoZoned(json.actual_end_time) ?? isoZoned(json.scheduled_end_time);
  const site = clean(json.status) ?? '';
  const status: AuctionInfo['status'] = CLOSED.test(site)
    ? 'closed'
    : site === 'accepting_bids'
      ? statusAt(ends, now) === 'closed'
        ? 'closing'
        : 'open'
      : statusAt(ends, now);
  const start = amount(json.start_amount, currency);
  // A high bid is a bid, unless the answer says nobody has bid (WP-10.11: the count can be missing)
  // or its amount does not read; then the start amount stands.
  const highBid = high === null ? null : amount(high.amount, currency);
  const hasBid = highBid !== null && (bids === null || bids > 0);
  const companyInfo = (json.company ?? {}) as Thing;
  const auction: AuctionInfo = {
    kind: json.online_only === true ? 'timed' : json.online_only === false ? 'live' : null,
    house: clean(companyInfo.name),
    auction_title: clean(json.auction_name),
    lot_number: clean(json.lot_identifier),
    starts_at: isoZoned(json.estimated_begin_time),
    ends_at: ends,
    tz_assumed: false,
    current_bid: hasBid ? highBid : null,
    starting_bid: hasBid ? null : start,
    bid_count: bids,
    estimate_low: amount(config.low_estimate, currency),
    estimate_high: amount(config.high_estimate, currency),
    buyers_premium_pct: null,
    pickup_location: clean(json.location_str),
    status,
    parent_url: ids ? `${u.origin}/ui/auctions/${ids.auction}` : null,
  };
  const imgs: string[] = [];
  for (const i of Array.isArray(json.images) ? json.images : []) {
    const im = (i ?? {}) as Thing;
    const src = absoluteUrl(im.xl ?? im.lg ?? im.sm, url);
    if (src && !imgs.includes(src)) imgs.push(src);
  }
  return result(url, ids?.lot ?? null, clean(json.name), imgs.slice(0, MAX_IMAGES), auction);
}

export async function refresh(
  url: string,
  fetcher: Fetcher,
  opts: ParseOptions = {},
): Promise<ListingResult> {
  const u = new URL(url);
  const ids = lotFromUrl(u);
  if (!ids) throw new AdapterError('unsupported_url', ID, `Not a lot page: ${url}`);
  const body = await fetchText(fetcher, ID, `${u.origin}/api/items/${ids.lot}`, {
    headers: { Accept: 'application/json' },
  });
  let json: Thing;
  try {
    json = JSON.parse(body) as Thing;
  } catch (e) {
    // A bot check answers with HTML.
    if (/<html|<!doctype/i.test(body))
      throw new AdapterError('challenge', ID, `Not JSON: ${url}`, { cause: e });
    throw new AdapterError('adapter', ID, `Not JSON: ${url}`, { cause: e });
  }
  return fromApi(json, url, { ...opts, now: opts.now ?? new Date() });
}

export const bidwrangler: SiteAdapter = {
  id: ID,
  domains: [
    'bidwrangler.com',
    'enlistedauctions.com',
    'wattsara.com',
    'circlecauction.com',
    'greenvalleyauctionsandmoving.com',
  ],
  accepts: (u) => lotFromUrl(u) !== null,
  claims: (u) => lotFromUrl(u) !== null,
  parse,
  refresh,
};
