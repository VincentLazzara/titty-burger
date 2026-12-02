// Proxibid lot pages (WP-4.6). One lot id is served in two forms, so the page content decides:
// - classic ASP ("Lot Details Classic"): open and upcoming lots at /…/lotInformation/<lid> and
//   /aspr/…/LotDetail.asp?lid=<lid>. Hidden inputs, a bid widget and inline countdown scripts.
// - Next.js at /lotinformation/<lid>/<slug>: closed lots (both URL forms redirect there) and some
//   open lots. `script#__NEXT_DATA__` holds `lotDetails` with UTC times.
// Classic times are countdowns in seconds. They count from the moment the server built the page:
// the navigation response of a live page, or the fetch time of a fetched one.
// The page-wide `MainDays…` countdown runs to the auction start, or for a started timed auction to
// the auction's estimated end (the last lot). The lot's own end is `LotTimeRem.push("<lid>,<s>")`.

import {
  missingFields,
  type AuctionInfo,
  type ListingResult,
  type Money,
  type ParseOptions,
} from './listing';
import { currencyCode, moneyAt, parseAmount } from './money';
import { AdapterError, type Fetcher, type FetchResponse, type SiteAdapter } from './site';
import { absoluteUrl, clean } from './structured';

const ID = 'proxibid';
const MAX_IMAGES = 40;
const LOT_PATH = /\/lotinformation\/(\d+)(?:[/?#]|$)/i;

export function lotIdFromUrl(url: URL): string | null {
  const m = LOT_PATH.exec(url.pathname);
  if (m) return m[1];
  const lid = url.searchParams.get('lid');
  return /\/LotDetail\.asp$/i.test(url.pathname) && lid && /^\d+$/.test(lid) ? lid : null;
}

// ---- challenge and block pages (Imperva fronts proxibid.com; S5)

const CHALLENGE_TEXT =
  /request unsuccessful|incapsula incident|pardon our interruption|additional security check|verify you are (?:a )?human|are you a robot|just a moment|checking your browser/i;
const BLOCK_TEXT =
  /access denied|you have been blocked|blocked by our security service|request (?:was )?blocked|error 1[56]\b/i;
// Every Proxibid page loads an Imperva script (`script[src*=_Incapsula_Resource]`): not a marker.
const INTERSTITIAL =
  'iframe[src*="_Incapsula_Resource" i], iframe#main-iframe, #challenge-form, ' +
  'iframe[src*="challenges.cloudflare.com"], script[src*="challenge-platform"]';

/** `challenge` or `blocked` when the document is a WAF page instead of a lot page. */
export function wafPage(doc: Document): 'challenge' | 'blocked' | null {
  if (doc.querySelector(INTERSTITIAL)) return 'challenge';
  const body = text(doc.body) ?? '';
  // A captcha frame alone is a form widget on a normal page; on a near-empty page it is the check.
  if (body.length < 2000 && doc.querySelector('iframe[src*="captcha" i]')) return 'challenge';
  const words = `${doc.title} ${body}`;
  if (BLOCK_TEXT.test(words)) return 'blocked';
  return CHALLENGE_TEXT.test(words) ? 'challenge' : null;
}

function wafError(kind: 'challenge' | 'blocked', url: string, status?: number): AdapterError {
  const what = kind === 'challenge' ? 'a bot check' : 'a block page';
  return new AdapterError(kind, ID, `Proxibid answered with ${what}: ${url}`, { status });
}

// ---- shared helpers

const HIDDEN_TAGS = new Set(['script', 'style', 'noscript', 'template']);

function text(el: Element | null | undefined): string | null {
  if (!el) return null;
  let out = '';
  for (const n of Array.from(el.childNodes)) {
    if (n.nodeType === 3) out += n.textContent;
    else if (n.nodeType === 1 && !HIDDEN_TAGS.has((n as Element).localName))
      out += text(n as Element) ?? '';
  }
  return clean(out);
}

const byId = (doc: Document, id: string) => doc.getElementById(id);
const inputValue = (doc: Document, id: string) => clean(byId(doc, id)?.getAttribute('value'));

function isoAt(ms: number): string {
  return new Date(Math.floor(ms / 1000) * 1000).toISOString().replace('.000Z', 'Z');
}

/** A machine time with a zone, normalized to UTC; no zone means unknown. */
function isoZoned(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})$/.test(raw))
    return null;
  const ms = Date.parse(raw);
  return Number.isFinite(ms) ? isoAt(ms) : null;
}

/** When the server built a live page: its navigation response. Null for fetched documents. */
function pageResponseMs(doc: Document, now: number): number | null {
  const perf = doc.defaultView?.performance;
  if (!perf || typeof perf.getEntriesByType !== 'function') return null;
  const nav = perf.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined;
  const at = nav && nav.responseStart > 0 ? perf.timeOrigin + nav.responseStart : NaN;
  return Number.isFinite(at) && at > 0 && at <= now + 1000 ? at : null;
}

function images(urls: unknown[], base: string): string[] {
  const out: string[] = [];
  for (const u of urls) {
    const abs = absoluteUrl(u, base);
    if (abs && !out.includes(abs)) out.push(abs);
  }
  return out.slice(0, MAX_IMAGES);
}

function result(url: string, f: Partial<ListingResult>, auction: AuctionInfo): ListingResult {
  const r: Omit<ListingResult, 'missing'> = {
    site: ID,
    kind: 'auction',
    url,
    listing_id: f.listing_id ?? null,
    title: f.title ?? null,
    images: f.images ?? [],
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

const AUCTION_NULLS: AuctionInfo = {
  kind: null,
  house: null,
  auction_title: null,
  lot_number: null,
  starts_at: null,
  ends_at: null,
  tz_assumed: false,
  current_bid: null,
  starting_bid: null,
  bid_count: null,
  estimate_low: null,
  estimate_high: null,
  buyers_premium_pct: null,
  pickup_location: null,
  status: null,
  parent_url: null,
};

/** Which bid a label names: Proxibid shows "Opening Bid" until the first bid, then "High Bid". */
function bidRole(label: string | null): 'current' | 'starting' | null {
  if (!label) return null;
  if (/\b(?:high|current|winning|leading)\s+bid\b|\bsold\b/i.test(label)) return 'current';
  if (/\b(?:opening|starting)\s+bid\b/i.test(label)) return 'starting';
  return null;
}

// ---- classic ASP page

type Countdown = { main: number | null; started: boolean | null; lotSeconds: number | null };

function scriptTexts(doc: Document): string[] {
  return Array.from(doc.querySelectorAll('script:not([src])'), (s) => s.textContent ?? '');
}

function countdown(scripts: string[], lid: string): Countdown {
  const state = scripts.find((s) => /\bvar\s+MainDays\b/.test(s)) ?? '';
  // Server values come first; the countdown function below them reassigns the same names.
  const head = state.split(/function\s+MainCountdown/)[0];
  const num = (name: string) => {
    const m = new RegExp(String.raw`\b${name}\s*=\s*(-?\d+)\s*;`).exec(head);
    return m ? Number(m[1]) : null;
  };
  const parts = [num('MainDays'), num('MainHours'), num('MainMins'), num('MainSecs')];
  const main = parts.every((p) => p !== null)
    ? (parts as number[]).reduce((acc, p, i) => acc + p * [86400, 3600, 60, 1][i], 0)
    : null;
  const started = /\bHasStarted\s*=\s*(true|false)\s*;/.exec(head)?.[1];
  let lotSeconds: number | null = null;
  for (const s of scripts)
    for (const m of s.matchAll(/LotTimeRem\.push\(\s*["'](\d+),(-?\d*)["']\s*\)/g))
      if (m[1] === lid && m[2] !== '') lotSeconds = Number(m[2]);
  return { main, started: started === undefined ? null : started === 'true', lotSeconds };
}

const UNIT_SECONDS: Record<string, number> = { day: 86400, hour: 3600, minute: 60, second: 1 };

/**
 * The time left that the page script shows on a live page ("2 Hours 48 Minutes"). It drops
 * everything below its second unit, so a value with days is too coarse to report.
 */
function displayedSeconds(raw: string | null): number | null {
  if (!raw) return null;
  const parts = Array.from(raw.matchAll(/(\d+)\s*(day|hour|minute|second)s?\b/gi));
  const rest = raw.replace(/(\d+)\s*(day|hour|minute|second)s?\b/gi, '').trim();
  if (!parts.length || rest !== '' || parts.some((p) => /^day$/i.test(p[2]))) return null;
  return parts.reduce((acc, p) => acc + Number(p[1]) * UNIT_SECONDS[p[2].toLowerCase()], 0);
}

function premium(doc: Document): number | null {
  const values = new Set<number>();
  for (const label of Array.from(doc.querySelectorAll('span'))) {
    if (!/^internet premium\s*:?$/i.test(clean(label.textContent) ?? '')) continue;
    const m = /^(\d{1,2}(?:\.\d+)?)\s*%$/.exec(clean(label.nextElementSibling?.textContent) ?? '');
    if (m) values.add(Number(m[1]));
  }
  return values.size === 1 ? [...values][0] : null;
}

function pickup(doc: Document): string | null {
  const texts = Array.from(doc.querySelectorAll('[id="locationLink"]'), (a) => clean(a.textContent))
    .filter((t): t is string => t !== null)
    .sort((a, b) => b.length - a.length);
  return texts[0] ?? null;
}

function classicKind(doc: Document, scripts: string[]): AuctionInfo['kind'] {
  const flag = inputValue(doc, 'IsTimedOnly');
  const fromFlag = flag === '1' ? 'timed' : flag === '0' ? 'live' : null;
  const type = scripts
    .map((s) => /AMPLITUDE_AUCTION_PAGE_CONTEXT[\s\S]*?auctionType:\s*"([^"]*)"/.exec(s)?.[1])
    .find(Boolean);
  const fromType = type === 'Timed' ? 'timed' : type === 'Live' ? 'live' : null;
  if (fromFlag && fromType && fromFlag !== fromType) return null;
  return fromFlag ?? fromType;
}

/**
 * The gallery script can list names that do not exist (lot 103133704: 100 "2008(n).jpg" names, 9 photos); the
 * page script drops those. So: the pictures the rendered gallery shows, else the first one only.
 */
function classicImages(doc: Document, scripts: string[], base: string): string[] {
  const pairs = scripts
    .filter((s) => s.includes('imageGalleryBootstrap'))
    .flatMap((s) =>
      Array.from(s.matchAll(/\{\s*thumbnail:\s*"([^"]+)",\s*original:\s*"([^"]+)"\s*\}/g)),
    )
    .map((m) => ({ thumbnail: absoluteUrl(m[1], base), original: absoluteUrl(m[2], base) }));
  const shown = new Set(
    Array.from(doc.querySelectorAll('#image-wrapper img'), (img) =>
      absoluteUrl(img.getAttribute('src'), base),
    ),
  );
  const seen = pairs.filter((p) => shown.has(p.thumbnail) || shown.has(p.original));
  if (seen.length)
    return images(
      seen.map((p) => p.original),
      base,
    );
  if (pairs.length) return images([pairs[0].original], base);
  const primary = scripts
    .map((s) => /\blboPrimaryImage\s*=\s*'([^']+)'/.exec(s)?.[1])
    .find(Boolean);
  return images(primary ? [primary] : [], base);
}

function parseClassic(doc: Document, url: string, opts: ParseOptions): ListingResult {
  const lid = inputValue(doc, 'LotID') ?? lotIdFromUrl(new URL(url));
  if (!lid) throw new AdapterError('adapter', ID, 'No lot id on the Proxibid page');
  const scripts = scriptTexts(doc);
  const now = (opts.now ?? new Date()).getTime();
  const builtAt = pageResponseMs(doc, now) ?? now;
  const kind = classicKind(doc, scripts);
  const clock = countdown(scripts, lid);

  const label = text(byId(doc, `statusLabel:${lid}`));
  const amount = parseAmount(text(byId(doc, `Bid:${lid}`)) ?? '');
  const currency =
    currencyCode(text(byId(doc, `Symbol:${lid}`))) ??
    currencyCode(inputValue(doc, 'currencyCode')) ??
    currencyCode(inputValue(doc, 'CurrencyCode'));
  const bid: Money | null = amount === null ? null : { amount, currency };
  const role = bidRole(label);

  let startsAt: string | null = null;
  let endsAt: string | null = null;
  let status: AuctionInfo['status'] = null;
  if (clock.started === false) {
    // Not started: the countdown runs to the start of bidding (timed) or of the sale (live).
    if (clock.main !== null) startsAt = isoAt(builtAt + clock.main * 1000);
    // Live sales take absentee bids before the start; timed lots take none.
    if (kind === 'live' && role) status = 'open';
  } else if (clock.started === true) {
    status = /\bsold\b/i.test(label ?? '') ? 'closed' : 'open';
    if (clock.lotSeconds !== null) {
      if (clock.lotSeconds > 0) endsAt = isoAt(builtAt + clock.lotSeconds * 1000);
      else if (kind === 'timed') status = 'closing';
    } else if (kind !== 'live') {
      const left = displayedSeconds(text(byId(doc, `TRem:${lid}`)));
      if (left !== null) endsAt = isoAt(now + left * 1000);
    }
  }

  return result(
    url,
    {
      listing_id: lid,
      title: text(doc.querySelector('h1.lotHeaderDescription')),
      images: classicImages(doc, scripts, url),
    },
    {
      ...AUCTION_NULLS,
      kind,
      house: inputValue(doc, 'SellerName'),
      auction_title: text(doc.querySelector('.breadCrumb a[href*="catalog.asp" i]')),
      lot_number:
        inputValue(doc, `lotNumber:${lid}`) ??
        clean(text(byId(doc, 'lotNumber'))?.replace(/^lot\s*#\s*/i, '')),
      starts_at: startsAt,
      ends_at: endsAt,
      current_bid: role === 'current' ? bid : null,
      starting_bid: role === 'starting' ? bid : null,
      buyers_premium_pct: premium(doc),
      pickup_location: pickup(doc),
      status,
    },
  );
}

// ---- Next.js page

type Json = Record<string, unknown>;
const obj = (v: unknown): Json | null =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Json) : null;

function nextLot(doc: Document): Json | null {
  const raw = doc.querySelector('script#__NEXT_DATA__')?.textContent;
  if (!raw) return null;
  try {
    return obj(obj(obj(JSON.parse(raw))?.props)?.pageProps)?.lotDetails as Json | null;
  } catch {
    return null;
  }
}

const CLOSED_STATUS = new Set(['SOLD', 'PASSED', 'UNSOLD', 'NOT_SOLD', 'CLOSED', 'ENDED']);

function address(a: Json | null): string | null {
  if (!a) return null;
  const region = [clean(a.state), clean(a.postalCode)].filter(Boolean).join(' ');
  const parts = [clean(a.address1), clean(a.city), region].filter(Boolean);
  return parts.length ? parts.join(', ') : null;
}

function parseNext(doc: Document, url: string, lot: Json): ListingResult {
  const auction = obj(lot.auction);
  const currency = currencyCode(auction?.currencyCode);
  const lotStatus = typeof lot.lotStatus === 'string' ? lot.lotStatus.toUpperCase() : null;
  const status: AuctionInfo['status'] =
    lotStatus === 'ACTIVE' ? 'open' : lotStatus && CLOSED_STATUS.has(lotStatus) ? 'closed' : null;
  const priceText = clean(lot.price);
  const m = priceText ? moneyAt(priceText, currency) : null;
  const price: Money | null =
    m && m.length === priceText!.length
      ? { amount: m.amount, currency: m.currency ?? currency }
      : null;
  // The price heading carries its own label ("CURRENT BID"); a closed lot shows "Lot Closed".
  const label = Array.from(doc.querySelectorAll('label[data-testid="label-mini"]'), (l) =>
    clean(l.textContent),
  ).find((t) => bidRole(t ?? null));
  const role = lotStatus === 'SOLD' ? 'current' : status === 'open' ? bidRole(label ?? null) : null;
  const lid = clean(lot.lotId) ?? lotIdFromUrl(new URL(url));
  const urls =
    Array.isArray(lot.imageUrls) && lot.imageUrls.length ? lot.imageUrls : [lot.imageUrl];

  return result(
    url,
    { listing_id: lid, title: clean(lot.title), images: images(urls, url) },
    {
      ...AUCTION_NULLS,
      house: clean(obj(auction?.auctionHouse)?.name),
      lot_number: clean(lot.lotNumber),
      starts_at: isoZoned(auction?.auctionStartTime),
      ends_at: isoZoned(lot.lotEndDate),
      current_bid: role === 'current' ? price : null,
      starting_bid: role === 'starting' ? price : null,
      pickup_location: address(obj(auction?.address)) ?? clean(lot.location),
      status,
    },
  );
}

// ---- adapter

function isClassic(doc: Document): boolean {
  return Boolean(doc.querySelector('h1.lotHeaderDescription, input#LotID'));
}

export function parse(doc: Document, url: string, opts: ParseOptions = {}): ListingResult {
  if (isClassic(doc)) return parseClassic(doc, url, opts);
  const lot = nextLot(doc);
  if (lot) return parseNext(doc, url, lot);
  const waf = wafPage(doc);
  if (waf) throw wafError(waf, url);
  throw new AdapterError('adapter', ID, `Not a Proxibid lot page: ${url}`);
}

/** Fetches the lot page as the host sends it; a WAF page is an error at any status. */
export async function refresh(
  url: string,
  fetcher: Fetcher,
  opts: ParseOptions = {},
): Promise<ListingResult> {
  let body: string;
  let res: FetchResponse;
  try {
    res = await fetcher(url);
    body = await res.text();
  } catch (e) {
    throw new AdapterError('network', ID, `Request failed: ${url}`, { cause: e });
  }
  const now = opts.now ?? new Date();
  const doc = new DOMParser().parseFromString(body, 'text/html');
  if (!res.ok) {
    const waf = wafPage(doc);
    if (waf) throw wafError(waf, url, res.status);
    throw new AdapterError('http', ID, `HTTP ${res.status}: ${url}`, { status: res.status });
  }
  return parse(doc, url, { ...opts, now });
}

export const proxibid: SiteAdapter = {
  id: ID,
  domains: ['proxibid.com'],
  accepts: (u) => lotIdFromUrl(u) !== null,
  parse,
  refresh,
};
