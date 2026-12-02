// HiBid lot pages (WP-3.2). Capture reads the Apollo cache that the server writes into
// script#hibid-state, then the rendered markup for what the cache does not have. Refresh posts the
// page's own GetLotDetails query to /graphql with countAsView false (S5).
//
// Facts from the recordings in fixtures/hibid (2026-10-12):
// - Wall times are US Eastern time with the label "EST" all year ("closes at: 10/12/2026 8:11:10
//   PM EST" was 00:11:10Z, from timeLeftSeconds). datetime.ts reads "EST" as America/New_York.
// - The page does not update bids or countdowns after it loads, so a relative time on a captured
//   page has an unknown age. Capture uses the absolute close time only.
// - After the close, bidCount and highBid read 0 unless the house shows the price realized.
// - After a client-side move from the catalog, the cache holds the catalog's Auction but no Lot.
//
// Catalogs (WP-6.2): the catalog page's cache holds Auction:<id> (name, house, open and close times
// as wall times without a zone, checkoutDateInfo = the pickup line, lotCount, address). Lots come
// from LotSearchLotOnly, 100 per request, read through the page's own fetch.

import { hostTimeZone, instantAt, type Instant } from './datetime';
import {
  missingFields,
  type AuctionCatalogPage,
  type AuctionInfo,
  type CatalogAuction,
  type CatalogLot,
  type ListingResult,
  type Money,
  type ParseOptions,
} from './listing';
import { currencyCode, parseAmount } from './money';
import { GET_LOT_DETAILS, LOT_SEARCH_LOT_ONLY } from './hibid_query';
import { AdapterError, type Fetcher, type FetchResponse, type SiteAdapter } from './site';
import { absoluteUrl, clean } from './structured';

const ID = 'hibid';
const LOT_PATH = /^\/lot\/(\d+)(?:\/|$)/;
const CATALOG_PATH = /^\/catalog\/(\d+)(?:\/|$)/;
/** Lots per LotSearchLotOnly request, as the catalog page asks. */
export const CATALOG_PAGE_LENGTH = 100;
/** 2,500 lots; a catalog read stops here (16-phase-6.md, WP-6.3). */
export const CATALOG_MAX_PAGES = 25;

type Obj = Record<string, unknown>;

type LotFacts = {
  title: string | null;
  lotNumber: string | null;
  images: string[];
  category: string | null;
  estimate: string | null;
  highBid: number | null;
  bidCount: number | null;
  priceRealized: number | null;
  status: string | null;
  isClosed: boolean | null;
  extended: boolean | null;
  secondsLeft: number | null;
  timeTitle: string | null;
  currency: string | null;
  auctionId: string | null;
};

type AuctionFacts = {
  title: string | null;
  bidType: string | null;
  typeText: string | null;
  house: string | null;
  currency: string | null;
  premiumText: string | null;
  premiumRate: number | null;
  location: string | null;
};

type Clock = { now: Date; zone: string; fresh: boolean };

const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);
const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const bool = (v: unknown): boolean | null => (typeof v === 'boolean' ? v : null);
const idOf = (v: unknown): string | null =>
  typeof v === 'number' || typeof v === 'string' ? clean(String(v)) : null;

function lotIdOf(url: string): string {
  const m = LOT_PATH.exec(new URL(url).pathname);
  if (!m) throw new AdapterError('unsupported_url', ID, `Not a HiBid lot page: ${url}`);
  return m[1];
}

/** An Apollo cache reference resolved, or the object itself (GraphQL responses are inline). */
function deref(cache: Obj | null, v: unknown): Obj | null {
  if (isObj(v) && typeof v.__ref === 'string') {
    const target = cache?.[v.__ref];
    return isObj(target) ? target : null;
  }
  return isObj(v) ? v : null;
}

function readCache(doc: Document): Obj | null {
  const text = doc.querySelector('script#hibid-state')?.textContent;
  if (!text) return null;
  try {
    const state: unknown = JSON.parse(text);
    return isObj(state) && isObj(state['apollo.state']) ? state['apollo.state'] : null;
  } catch {
    return null;
  }
}

function pictures(lot: Obj, base: string): string[] {
  const url = (p: unknown) => (isObj(p) ? absoluteUrl(p.fullSizeLocation, base) : null);
  const list = (Array.isArray(lot.pictures) ? lot.pictures : []).map(url);
  const out = new Set(list.filter((u): u is string => u !== null));
  const featured = url(lot.featuredPicture);
  if (!out.size && featured) out.add(featured);
  return [...out];
}

/** "Root > Child > Leaf" from the category nodes, which name their parent by id. */
function categoryPath(raw: unknown, cache: Obj | null): string | null {
  const nodes = (Array.isArray(raw) ? raw : []).map((n) => deref(cache, n)).filter(isObj);
  const byId = new Map(nodes.map((n) => [idOf(n.id), n]));
  const parents = new Set(nodes.map((n) => idOf(n.parentCategoryId)));
  let node = nodes.find((n) => !parents.has(idOf(n.id)));
  const names: string[] = [];
  const seen = new Set<unknown>();
  while (node && !seen.has(node)) {
    seen.add(node);
    const name = clean(node.categoryName);
    if (name) names.unshift(name);
    node = byId.get(idOf(node.parentCategoryId));
  }
  return names.length ? names.join(' > ') : null;
}

function location(...parts: unknown[]): string | null {
  const [street, city, state, zip] = parts.map(clean);
  const region = [state, zip].filter(Boolean).join(' ') || null;
  const place = [city, region].filter(Boolean).join(', ') || null;
  const out = [street && !/^online$/i.test(street) ? street : null, place].filter(Boolean);
  return out.length ? out.join(', ') : null;
}

function lotFacts(lot: Obj, base: string, cache: Obj | null): LotFacts {
  const state = deref(cache, lot.lotState) ?? {};
  const auction = deref(cache, lot.auction);
  return {
    title: clean(lot.lead),
    lotNumber: clean(lot.lotNumber),
    images: pictures(lot, base),
    category: categoryPath(lot.category, cache),
    estimate: clean(lot.estimate),
    highBid: num(state.highBid),
    bidCount: num(state.bidCount),
    priceRealized: num(state.priceRealized),
    status: clean(state.status),
    isClosed: bool(state.isClosed),
    extended: bool(state.biddingExtended),
    secondsLeft: num(state.timeLeftSeconds),
    timeTitle: clean(state.timeLeftTitle),
    currency: null,
    auctionId: auction ? idOf(auction.id) : null,
  };
}

function auctionFacts(auction: Obj, cache: Obj | null): AuctionFacts {
  const auctioneer = deref(cache, auction.auctioneer) ?? {};
  return {
    title: clean(auction.eventName),
    bidType: clean(auction.bidType),
    typeText: null,
    house: clean(auctioneer.name),
    currency: currencyCode(auction.currencyAbbreviation),
    premiumText: clean(auction.buyerPremium),
    premiumRate: num(auction.buyerPremiumRate),
    location: location(
      auction.eventAddress,
      auction.eventCity,
      auction.eventState,
      auction.eventZip,
    ),
  };
}

// ---- rendered markup, for what the cache does not have

/** The lines of an address cell (<br> breaks them), without the word "Online". */
function addressLines(el: Element | null | undefined): string | null {
  if (!el) return null;
  let out = '';
  const walk = (n: Node) => {
    if (n.nodeType === 3) out += n.nodeValue ?? '';
    else if ((n as Element).tagName?.toLowerCase() === 'br') out += '\n';
    else n.childNodes.forEach(walk);
  };
  walk(el);
  const parts = out.split('\n').map(clean);
  return parts.filter((p) => p && !/^online$/i.test(p)).join(', ') || null;
}

/** "High Bid: 140.00 USD" → amount and currency. */
function amountIn(
  text: string | null | undefined,
): { amount: number; currency: string | null } | null {
  const m = /(\d[\d,]*(?:\.\d+)?)\s*([A-Z]{3})?\b/.exec(text ?? '');
  const amount = m ? parseAmount(m[1]) : null;
  return m && amount !== null ? { amount, currency: currencyCode(m[2]) } : null;
}

/** Gallery thumbnails are the full-size URL with "&h=200&w=200" added; the main image is 720 px. */
function galleryImages(doc: Document, base: string): string[] {
  const urls = (selector: string) =>
    Array.from(doc.querySelectorAll(selector), (el) => {
      const m = /url\((["']?)(.+?)\1\)/.exec(el.getAttribute('style') ?? '');
      return m && absoluteUrl(m[2].replace(/&h=\d+&w=\d+$/, ''), base);
    }).filter((u): u is string => u !== null);
  const og = doc.querySelector('meta[property="og:image"]')?.getAttribute('content');
  const found = urls('.ngx-gallery-thumbnail');
  if (!found.length) found.push(...urls('.ngx-gallery-image'));
  if (!found.length && absoluteUrl(og, base)) found.push(absoluteUrl(og, base)!);
  return [...new Set(found)];
}

function domFacts(doc: Document, lotId: string, base: string) {
  const panel = doc.getElementById(`lot-details-${lotId}`);
  if (!panel) return { lot: null, auction: null };
  const rows = new Map<string, Element>();
  for (const tr of Array.from(doc.querySelectorAll('tr'))) {
    const label = clean(tr.querySelector('th')?.textContent)?.toLowerCase();
    const td = tr.querySelector('td');
    if (label && td && !rows.has(label)) rows.set(label, td);
  }
  const row = (label: string) => clean(rows.get(label)?.textContent);
  const head = /^Lot\s*#\s*:\s*(.*?)\s+-\s+(.+)$/i.exec(
    clean(doc.querySelector('.page-header h1')?.textContent) ?? '',
  );
  const high = amountIn(doc.querySelector('.lot-high-bid')?.textContent);
  const count = /(\d[\d,]*)\s+Bids?\b/i.exec(
    doc.querySelector('.lot-bid-history')?.textContent ?? '',
  );
  const timeTitle = clean(doc.querySelector('.lot-time-left [title]')?.getAttribute('title'));
  const realized = doc.querySelector('.lot-price-realized');
  const closed = Boolean(realized) || /\bclosed at\b/i.test(timeTitle ?? '');
  const status = closed
    ? 'CLOSED'
    : /\bis closing\b/i.test(timeTitle ?? '')
      ? 'CLOSED_SHOW_STATUS'
      : /\bcloses at\b/i.test(timeTitle ?? '')
        ? 'OPEN'
        : null;
  const crumbs = Array.from(doc.querySelectorAll('.breadcrumb-item a[href^="/lots/"]'))
    .map((a) => clean(a.textContent))
    .filter(Boolean);
  const lot: LotFacts = {
    title: head?.[2] ?? row('lead'),
    lotNumber: row('lot #') ?? clean(head?.[1]),
    images: galleryImages(doc, base),
    category: crumbs.length ? crumbs.join(' > ') : null,
    estimate: null,
    highBid: high?.amount ?? null,
    bidCount: count ? parseAmount(count[1]) : null,
    priceRealized: amountIn(realized?.textContent)?.amount ?? null,
    status,
    isClosed: status ? closed : null,
    extended: null,
    secondsLeft: null,
    timeTitle,
    currency: high?.currency ?? null,
    auctionId: clean(panel.getAttribute('data-event-id')),
  };
  const auction: AuctionFacts = {
    title: row('name'),
    bidType: null,
    typeText: row('type') ?? clean(doc.querySelector('.bid-type')?.textContent),
    house: row('auctioneer') ?? clean(doc.querySelector('.lot-company-page-link')?.textContent),
    currency: currencyCode(row('currency')),
    premiumText: row('buyer premium'),
    premiumRate: null,
    location:
      addressLines(rows.get('location')) ??
      clean(doc.querySelector('app-city-state-zip-link a')?.textContent),
  };
  return { lot, auction };
}

/** Fills the empty fields of `a` from `b`. */
function merge<T extends object>(a: T | null, b: T | null): T | null {
  if (!a || !b) return a ?? b;
  const out = { ...a } as Record<string, unknown>;
  for (const [k, v] of Object.entries(b)) {
    const cur = out[k];
    if (cur === null || (Array.isArray(cur) && cur.length === 0)) out[k] = v;
  }
  return out as T;
}

// ---- ListingResult

function statusOf(l: LotFacts): AuctionInfo['status'] {
  if (l.isClosed === true || l.status === 'CLOSED') return 'closed';
  if (l.status === 'CLOSED_SHOW_STATUS' || (l.status === 'OPEN' && l.extended === true))
    return 'closing';
  return l.status === 'OPEN' ? 'open' : null;
}

function kindOf(a: AuctionFacts): AuctionInfo['kind'] {
  if (a.bidType === 'INTERNET_ONLY') return 'timed';
  if (a.bidType === 'SIMULCAST') return 'live';
  if (a.bidType === null && /\bonline only\b/i.test(a.typeText ?? '')) return 'timed';
  if (a.bidType === null && /\b(?:live|webcast)\b/i.test(a.typeText ?? '')) return 'live';
  return null;
}

const round2 = (n: number) => Math.round(n * 100) / 100;

/** Rate 1.12 means 12 %. The text and the rate must agree when both are given. */
function premiumOf(a: AuctionFacts): number | null {
  const fromRate =
    a.premiumRate !== null && a.premiumRate > 1 && a.premiumRate < 2
      ? round2((a.premiumRate - 1) * 100)
      : null;
  const t = a.premiumText ?? '';
  const near =
    /(\d+(?:\.\d+)?)\s*%\s*(?:buyer'?s?'?\s*premium|bp\b)/i.exec(t) ??
    /premium[^%\d]{0,20}(\d+(?:\.\d+)?)\s*%/i.exec(t);
  const all = t.match(/\d+(?:\.\d+)?\s*%/g) ?? [];
  const fromText = near ? Number(near[1]) : all.length === 1 ? parseFloat(all[0]) : null;
  if (fromRate !== null && fromText !== null) return fromRate === fromText ? fromRate : null;
  const pct = fromRate ?? fromText;
  return pct !== null && pct <= 100 ? pct : null;
}

function estimateOf(text: string | null, currency: string | null): [Money | null, Money | null] {
  const parts = (text ?? '').split(/\s*(?:-|–|\bto\b)\s*/i);
  const amounts = parts.map((p) => amountIn(p)?.amount ?? null);
  if (parts.length !== 2 || amounts.some((a) => a === null) || amounts[0]! > amounts[1]!)
    return [null, null];
  return [
    { amount: amounts[0]!, currency },
    { amount: amounts[1]!, currency },
  ];
}

/** "closes at: 10/12/2026 8:11:10 PM EST" and "closed at: …" as an instant. */
function titleInstant(title: string | null, zone: string): Instant | null {
  const m =
    /\bclose[sd] at:?\s*(\d{1,2})\/(\d{1,2})\/(\d{4})\s+(\d{1,2}:\d{2}(?::\d{2})?\s*[AP]M\b(?:\s+[A-Z]{2,5}\b)?)/i.exec(
      title ?? '',
    );
  if (!m) return null;
  return instantAt(`${m[3]}-${m[1].padStart(2, '0')}-${m[2].padStart(2, '0')} ${m[4]}`, zone);
}

function endTime(l: LotFacts, closed: boolean, clock: Clock): Instant | null {
  const relative =
    clock.fresh && l.secondsLeft !== null
      ? {
          iso: new Date(Math.round(clock.now.getTime() / 1000 + l.secondsLeft) * 1000)
            .toISOString()
            .replace('.000Z', 'Z'),
          tzAssumed: false,
        }
      : null;
  // A fresh countdown is exact while the lot is open; after the close the stated time is.
  if (relative && !closed) return relative;
  return titleInstant(l.timeTitle, clock.zone) ?? relative;
}

function build(
  url: string,
  lotId: string,
  l: LotFacts,
  a: AuctionFacts | null,
  clock: Clock,
): ListingResult {
  const au: AuctionFacts = a ?? {
    title: null,
    bidType: null,
    typeText: null,
    house: null,
    currency: null,
    premiumText: null,
    premiumRate: null,
    location: null,
  };
  const currency = au.currency ?? l.currency;
  const money = (n: number | null): Money | null =>
    n !== null && n > 0 ? { amount: n, currency } : null;
  const status = statusOf(l);
  const closed = status === 'closed';
  const bids = l.bidCount;
  const time = endTime(l, closed, clock);
  const [estimateLow, estimateHigh] = estimateOf(l.estimate, currency);
  const auction: AuctionInfo = {
    kind: kindOf(au),
    house: au.house,
    auction_title: au.title,
    lot_number: l.lotNumber,
    starts_at: null,
    ends_at: time?.iso ?? null,
    tz_assumed: time?.tzAssumed ?? false,
    current_bid: closed
      ? (money(l.priceRealized) ?? (bids !== null && bids > 0 ? money(l.highBid) : null))
      : bids === 0
        ? null
        : money(l.highBid),
    starting_bid: null,
    // A closed lot reads 0 bids when the house hides its results.
    bid_count: closed && bids === 0 ? null : bids,
    estimate_low: estimateLow,
    estimate_high: estimateHigh,
    buyers_premium_pct: premiumOf(au),
    pickup_location: au.location,
    status,
    parent_url: l.auctionId ? new URL(`/catalog/${l.auctionId}`, url).href : null,
  };
  const r: Omit<ListingResult, 'missing'> = {
    site: ID,
    kind: 'auction',
    url,
    listing_id: lotId,
    title: l.title,
    images: l.images,
    price: null,
    shop: au.house,
    condition: null,
    variant: null,
    category: l.category,
    auction,
    source: `adapter:${ID}`,
  };
  return { ...r, missing: missingFields(r) };
}

function parse(doc: Document, url: string, opts: ParseOptions): ListingResult {
  const lotId = lotIdOf(url);
  const cache = readCache(doc);
  const cached = deref(cache, cache?.[`Lot:${lotId}`]);
  const dom = domFacts(doc, lotId, url);
  const lot = merge(cached && lotFacts(cached, url, cache), dom.lot);
  if (!lot) throw new AdapterError('adapter', ID, `No data for lot ${lotId} on the page`);
  // The cache keeps the auction (the parent catalog page's data) by id.
  const cachedAuction = lot.auctionId ? deref(cache, cache?.[`Auction:${lot.auctionId}`]) : null;
  const auction = merge(cachedAuction && auctionFacts(cachedAuction, cache), dom.auction);
  const clock = {
    now: opts.now ?? new Date(),
    zone: opts.timeZone ?? hostTimeZone(),
    fresh: false,
  };
  return build(url, lotId, lot, auction, clock);
}

function lotFromResponse(text: string, lotId: string): Obj {
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch (e) {
    throw new AdapterError('adapter', ID, 'The GraphQL response is not JSON', { cause: e });
  }
  const errors = isObj(body) && Array.isArray(body.errors) ? body.errors : [];
  if (errors.length)
    throw new AdapterError('adapter', ID, 'GraphQL error', {
      details: errors.map((e) => (isObj(e) ? String(e.message) : String(e))),
    });
  const data = isObj(body) && isObj(body.data) ? body.data : null;
  const access = data && isObj(data.lot) ? data.lot : null;
  const lot = access && isObj(access.lot) ? access.lot : null;
  if (!lot)
    throw new AdapterError(
      'adapter',
      ID,
      `Lot ${lotId} is not available (${clean(access?.accessability) ?? 'no data'})`,
    );
  if (idOf(lot.id) !== lotId)
    throw new AdapterError('adapter', ID, `The response is for lot ${idOf(lot.id)}, not ${lotId}`);
  return lot;
}

// Cloudflare fronts hibid.com (S5). "Just a moment..." is its bot check; "Attention Required" and
// error 1020 are its block page.
const CHALLENGE = /just a moment|challenge-platform|cf-chl|challenges\.cloudflare\.com/i;
const BLOCK = /attention required|you have been blocked|error 10(?:0[56]|20)\b/i;

/** POSTs the query; a bot check is `challenge`, a refusal (403, 429, block page) is `blocked`. */
async function post(fetcher: Fetcher, url: string, body: string): Promise<string> {
  let res: FetchResponse;
  try {
    res = await fetcher(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body,
    });
  } catch (e) {
    throw new AdapterError('network', ID, `Request failed: ${url}`, { cause: e });
  }
  const text = await res.text().catch(() => '');
  const html = /^\s*</.test(text);
  const status = res.status;
  if (html && CHALLENGE.test(text))
    throw new AdapterError('challenge', ID, `HiBid answered with a bot check: ${url}`, { status });
  if ((html && BLOCK.test(text)) || status === 403 || status === 429)
    throw new AdapterError('blocked', ID, `HiBid refused the request (HTTP ${status}): ${url}`, {
      status,
    });
  if (!res.ok) throw new AdapterError('http', ID, `HTTP ${status}: ${url}`, { status });
  return text;
}

async function refresh(url: string, fetcher: Fetcher, opts: ParseOptions): Promise<ListingResult> {
  const lotId = lotIdOf(url);
  const body = JSON.stringify({
    operationName: 'GetLotDetails',
    variables: { countAsView: false, lotId },
    query: GET_LOT_DETAILS,
  });
  const text = await post(fetcher, new URL('/graphql', url).href, body);
  const lot = lotFromResponse(text, lotId);
  const auction = deref(null, lot.auction);
  const clock = { now: opts.now ?? new Date(), zone: opts.timeZone ?? hostTimeZone(), fresh: true };
  return build(url, lotId, lotFacts(lot, url, null), auction && auctionFacts(auction, null), clock);
}

// ---- catalogs (WP-6.2)

function catalogIdOf(url: string): string {
  const m = CATALOG_PATH.exec(new URL(url).pathname);
  if (!m) throw new AdapterError('unsupported_url', ID, `Not a HiBid catalog page: ${url}`);
  return m[1];
}

function catalogAuction(cache: Obj | null, auctionId: string, zone: string): CatalogAuction | null {
  const a = deref(cache, cache?.[`Auction:${auctionId}`]);
  if (!a) return null;
  const facts = auctionFacts(a, cache);
  // Wall times without a zone, like the lot pages' "EST" times: read in the house's zone.
  const wall = (v: unknown) => (typeof v === 'string' ? instantAt(v, zone) : null);
  const starts = wall(a.bidOpenDateTime);
  const ends = wall(a.bidCloseDateTime);
  const state = deref(cache, a.auctionState);
  return {
    title: facts.title,
    house: facts.house,
    kind: kindOf(facts),
    starts_at: starts?.iso ?? null,
    ends_at: ends?.iso ?? null,
    tz_assumed: (ends ?? starts)?.tzAssumed ?? false,
    pickup_text: clean(a.checkoutDateInfo),
    pickup_location: facts.location,
    lot_count: num(a.lotCount) ?? num(state?.openLotCount),
    currency: facts.currency,
    buyers_premium_pct: premiumOf(facts),
  };
}

function catalogLot(
  raw: Obj,
  base: string,
  currency: string | null,
  clock: Clock,
): CatalogLot | null {
  const id = idOf(raw.id);
  if (!id) return null;
  const url = new URL(`/lot/${id}`, base).href;
  const facts = lotFacts(raw, base, null);
  const r = build(url, id, facts, currency ? { ...NO_AUCTION, currency } : null, clock);
  const a = r.auction!;
  return {
    site_lot_id: id,
    lot_number: a.lot_number,
    url,
    title: r.title,
    description: clean(raw.description),
    image_urls: r.images,
    category: r.category,
    estimate_low: a.estimate_low,
    estimate_high: a.estimate_high,
    current_bid: a.current_bid,
    bid_count: a.bid_count,
    ends_at: a.ends_at,
    tz_assumed: a.tz_assumed,
    status: a.status,
  };
}

const NO_AUCTION: AuctionFacts = {
  title: null,
  bidType: null,
  typeText: null,
  house: null,
  currency: null,
  premiumText: null,
  premiumRate: null,
  location: null,
};

function pageFromResponse(text: string): Obj {
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch (e) {
    throw new AdapterError('adapter', ID, 'The GraphQL response is not JSON', { cause: e });
  }
  const errors = isObj(body) && Array.isArray(body.errors) ? body.errors : [];
  if (errors.length)
    throw new AdapterError('adapter', ID, 'GraphQL error', {
      details: errors.map((e) => (isObj(e) ? String(e.message) : String(e))),
    });
  const data = isObj(body) && isObj(body.data) ? body.data : null;
  const search = data && isObj(data.lotSearch) ? data.lotSearch : null;
  const paged = search && isObj(search.pagedResults) ? search.pagedResults : null;
  if (!paged || !Array.isArray(paged.results))
    throw new AdapterError('adapter', ID, 'The response has no lot list');
  return paged;
}

/** A catalog page that HiBid serves on a house's own domain: its cache names the auction. */
function detect(doc: Document, url: string): boolean {
  const m = CATALOG_PATH.exec(new URL(url).pathname);
  return Boolean(m && readCache(doc)?.[`Auction:${m[1]}`]);
}

async function listLots(
  doc: Document | null,
  url: string,
  fetcher: Fetcher,
  page: number,
  opts: ParseOptions,
): Promise<AuctionCatalogPage> {
  const auctionId = catalogIdOf(url);
  if (!Number.isInteger(page) || page < 1 || page > CATALOG_MAX_PAGES)
    throw new AdapterError('adapter', ID, `Page ${page} is outside 1-${CATALOG_MAX_PAGES}`);
  const zone = opts.timeZone ?? hostTimeZone();
  const auction = doc ? catalogAuction(readCache(doc), auctionId, zone) : null;
  const body = JSON.stringify({
    operationName: 'LotSearchLotOnly',
    variables: {
      auctionId: Number(auctionId),
      pageNumber: page,
      pageLength: CATALOG_PAGE_LENGTH,
      status: 'ALL',
      sortOrder: 'LOT_NUMBER',
      countAsView: false,
    },
    query: LOT_SEARCH_LOT_ONLY,
  });
  const paged = pageFromResponse(await post(fetcher, new URL('/graphql', url).href, body));
  const clock = { now: opts.now ?? new Date(), zone, fresh: true };
  const lots = (paged.results as unknown[])
    .filter(isObj)
    .map((raw) => catalogLot(raw, url, auction?.currency ?? null, clock))
    .filter((l): l is CatalogLot => l !== null);
  const total = num(paged.totalCount);
  const size = num(paged.pageLength) ?? CATALOG_PAGE_LENGTH;
  return {
    site: ID,
    url,
    site_auction_id: auctionId,
    page,
    page_size: size,
    total,
    has_more:
      lots.length > 0 && page < CATALOG_MAX_PAGES && (total === null || page * size < total),
    auction: page === 1 ? auction : null,
    lots,
  };
}

export const hibid: SiteAdapter = {
  id: ID,
  domains: ['hibid.com'],
  accepts: (u) => LOT_PATH.test(u.pathname),
  parse,
  refresh,
  catalog: { accepts: (u) => CATALOG_PATH.test(u.pathname), detect, listLots },
};
