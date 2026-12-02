// LiveAuctioneers lot pages (WP-4.5). Fetched HTML carries the lot data in the inline script
// `window.__data={…}`: a JavaScript object literal (it holds `undefined`), not JSON. After
// hydration the page removes that script and its global (seen 2026-10-12 in a WKWebView, lot
// 241963564), so a rendered page is read from its markup (`fromMarkup`). JSON-LD gives only
// condition and category: its offer dates and prices are not lot values.

import { AdapterError, type Fetcher, type FetchResponse, type SiteAdapter } from './site';
import {
  missingFields,
  type AuctionInfo,
  type ListingResult,
  type Money,
  type ParseOptions,
} from './listing';
import { hostTimeZone, instantAt } from './datetime';
import { currencyCode, moneyAt, sharedSymbolHint } from './money';
import {
  clean,
  metaCurrencies,
  metaMap,
  pickProduct,
  productFields,
  readJsonLd,
  statedCurrencies,
  typesOf,
  type Thing,
} from './structured';

export const LIVEAUCTIONEERS_ID = 'liveauctioneers';
const IMAGE_HOST = 'https://p1.liveauctioneers.com';
const STATE_PREFIX = /^\s*window\.__data\s*=\s*/;
// Imperva fronts liveauctioneers.com (S5). Every lot page loads its `_Incapsula_Resource` script
// and names hCaptcha in the cookie notice, so only pages without the state are checked.
const CHALLENGE_NODES =
  'iframe[src*="_Incapsula_Resource" i], iframe[src*="captcha" i], .g-recaptcha, .h-captcha';
const CHALLENGE_TEXT =
  /request unsuccessful|incapsula incident|pardon our interruption|additional security check|verify you are (?:a )?human|are you a robot|checking your browser/i;
const BLOCK_TEXT = /access denied|you have been blocked|request (?:was )?blocked/i;
const MAX_DEPTH = 200;
// Rendered lot page (hydrated): the lot area, its navigation line and the bid panel.
const MAIN = '#item-page-main';
const NAV = 'nav[data-hui-id="LotNavigation"]';
const BID_PANEL = '[data-testid="bid-canvas-container"]';
const PHOTO = /^\/(\d+)\/(\d+)\/(\d+)_(\d+)_x\.jpg$/;

type Obj = { [key: string]: unknown };

const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

/**
 * Reads one value of the state literal at `start`: JSON, plus `undefined`, `NaN` and `Infinity` (null),
 * unquoted keys and `Array.prototype.slice.call({…})` (seen on the home page). Anything else
 * throws: page and extension CSPs block eval.
 */
export function readLiteral(src: string, start = 0): unknown {
  let i = start;
  const fail = (what: string): never => {
    throw new Error(`window.__data: ${what} at ${i}`);
  };
  const sticky = (re: RegExp): string | null => {
    re.lastIndex = i;
    const m = re.exec(src);
    if (!m) return null;
    i = re.lastIndex;
    return m[0];
  };
  const ws = () => void sticky(/\s*/y);
  const expect = (c: string) => {
    ws();
    if (src[i] !== c) fail(`expected ${c}`);
    i++;
  };
  const str = (): string => {
    const tok = sticky(/"(?:[^"\\]|\\[\s\S])*"/y) ?? fail('bad string');
    const hex = (c: string) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`;
    // JSON.parse rejects raw control characters inside strings; the page may not escape them.
    // eslint-disable-next-line no-control-regex
    return JSON.parse(tok.replace(/[\u0000-\u001f]/g, hex)) as string;
  };
  const value = (depth: number): unknown => {
    if (depth > MAX_DEPTH) fail('too deep');
    ws();
    const c = src[i];
    if (c === '{' || c === '[') {
      const close = c === '{' ? '}' : ']';
      const out: Obj | unknown[] = c === '{' ? {} : [];
      i++;
      ws();
      if (src[i] === close) return (i++, out);
      for (;;) {
        if (Array.isArray(out)) out.push(value(depth + 1));
        else {
          ws();
          const key = src[i] === '"' ? str() : (sticky(/[A-Za-z_$][\w$]*|\d+/y) ?? fail('bad key'));
          expect(':');
          out[key] = value(depth + 1);
        }
        ws();
        if (src[i] === ',') i++;
        else if (src[i] === close) return (i++, out);
        else fail(`expected , or ${close}`);
      }
    }
    if (c === '"') return str();
    const num = sticky(/-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/y);
    if (num !== null) return Number(num);
    const word = sticky(/-?[A-Za-z_$][\w$.]*/y);
    if (word === 'true' || word === 'false') return word === 'true';
    if (word === 'null' || word === 'undefined') return null;
    if (word === 'NaN' || word === 'Infinity' || word === '-Infinity') return null;
    if (word === 'Array.prototype.slice.call') {
      expect('(');
      const like = value(depth + 1);
      expect(')');
      if (!isObj(like)) return fail('array-like object expected');
      const n = typeof like.length === 'number' ? like.length : 0;
      return Array.from({ length: n }, (_, k) => like[k] ?? null);
    }
    return fail(word ? `unsupported ${word}` : 'unexpected character');
  };
  return value(0);
}

/** The page state, or null when the document has no `window.__data` script. */
export function pageState(doc: Document): Obj | null {
  for (const s of Array.from(doc.querySelectorAll('script:not([src])'))) {
    const text = s.textContent ?? '';
    const m = STATE_PREFIX.exec(text);
    if (!m) continue;
    const state = readLiteral(text, m[0].length);
    if (!isObj(state)) throw new Error('window.__data is not an object');
    return state;
  }
  return null;
}

const byId = (state: Obj, slice: string, id: unknown): Obj | null => {
  const s = state[slice];
  const v = isObj(s) && isObj(s.byId) ? s.byId[String(id)] : undefined;
  return isObj(v) ? v : null;
};
const positive = (v: unknown): number | null =>
  typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null;
const count = (v: unknown): number | null =>
  Number.isInteger(v) && (v as number) >= 0 ? (v as number) : null;

/** Unix seconds to ISO 8601 UTC. */
function instant(v: unknown): string | null {
  const s = positive(v);
  if (s === null) return null;
  const d = new Date(s * 1000);
  const y = d.getUTCFullYear();
  return y < 2000 || y > 2100 ? null : d.toISOString().replace('.000Z', 'Z');
}

function itemIdOf(url: URL, state: Obj): string | null {
  const m = /^\/item\/(\d+)/.exec(url.pathname);
  if (m) return m[1];
  const pr = state.priceResults;
  return /^\/price-result\//.test(url.pathname) && isObj(pr) && positive(pr.slugItemId)
    ? String(pr.slugItemId)
    : null;
}

/** A single-rate premium; a tiered one (middle or high rate) is not one number. */
function premium(catalog: Obj | null): number | null {
  const bp = catalog?.buyersPremium;
  if (!isObj(bp) || bp.middle != null || bp.high != null) return null;
  const low = bp.low;
  return typeof low === 'number' && low >= 0 && low <= 100 ? low : null;
}

function pickup(loc: unknown): string | null {
  if (!isObj(loc)) return null;
  const region = [clean(loc.region), clean(loc.postalCode)].filter(Boolean).join(' ');
  const parts = [clean(loc.city), region || null, clean(loc.countryCode)].filter(Boolean);
  return parts.length ? parts.join(', ') : null;
}

function images(item: Obj, itemId: string, fallback: string[]): string[] {
  const { sellerId, catalogId, photos, imageVersion } = item;
  if (!positive(sellerId) || !positive(catalogId) || !Array.isArray(photos)) return fallback;
  const version = positive(imageVersion) ? `&version=${imageVersion}` : '';
  const urls = photos
    .filter((n): n is number => Number.isInteger(n) && n > 0)
    .map((n) => `${IMAGE_HOST}/${sellerId}/${catalogId}/${itemId}_${n}_x.jpg?quality=70${version}`);
  return urls.length ? [...new Set(urls)] : fallback;
}

/** Category pages (`/c/…`) of the BreadcrumbList, joined with " > ". */
function category(all: Thing[], base: string): string | null {
  const bc = all.find((n) => typesOf(n).includes('BreadcrumbList'));
  const items = bc && Array.isArray(bc.itemListElement) ? (bc.itemListElement as Thing[]) : [];
  const names = items
    .filter(isObj)
    .sort((a, b) => Number(a.position ?? 0) - Number(b.position ?? 0))
    .filter((e) => {
      const ref = isObj(e.item) ? e.item['@id'] : undefined;
      try {
        return typeof ref === 'string' && new URL(ref, base).pathname.startsWith('/c/');
      } catch {
        return false;
      }
    })
    .map((e) => clean(isObj(e.item) ? e.item.name : e.name))
    .filter((n): n is string => !!n);
  return names.length ? names.join(' > ') : null;
}

function parentUrl(doc: Document, url: string, catalogId: unknown): string | null {
  if (!positive(catalogId)) return null;
  const link = doc.querySelector(`a[href^="/catalog/${catalogId}_"]`)?.getAttribute('href');
  return new URL(link ?? `/catalog/${catalogId}/`, url).href;
}

/** The catalog link of a rendered page: `/catalog/<id>_<slug>/`, with its `h2` title when shown. */
function catalogLink(doc: Document, url: string): { href: string; title: string | null } | null {
  const links = Array.from(doc.querySelectorAll('a[href^="/catalog/"]')).filter((a) =>
    /^\/catalog\/\d+_/.test(a.getAttribute('href') ?? ''),
  );
  const a = links.find((l) => l.querySelector('h2')) ?? links[0];
  if (!a) return null;
  return {
    href: new URL(a.getAttribute('href')!, url).href,
    title: clean(a.querySelector('h2')?.textContent),
  };
}

function kindOf(item: Obj): AuctionInfo['kind'] {
  const live = item.isLiveAuction === true;
  const timed = item.isTimedAuction === true || item.isTimedPlusAuction === true;
  return live === timed ? null : live ? 'live' : 'timed';
}

function statusOf(item: Obj): AuctionInfo['status'] {
  if (item.isSold === true || item.isPassed === true || item.catalogStatus === 'done')
    return 'closed';
  if (item.isExtended === true) return 'closing';
  if (item.isAvailable === false) return null;
  return item.catalogStatus === 'online' || item.catalogStatus === 'live' ? 'open' : null;
}

/**
 * The lot end. Only Timed+ lots state one: before a sale starts, timed and live lots carry
 * `lotEndTimeEstimatedTs` equal to `saleStartTs` or 60 s after it, and the page shows only
 * "The auction starts".
 */
function endsAt(item: Obj): string | null {
  if (item.isTimedPlusAuction !== true) return null;
  const end = positive(item.lotEndTimeEstimatedTs);
  return end !== null && end > (positive(item.saleStartTs) ?? 0) + 60 ? instant(end) : null;
}

/** `challenge` or `blocked` when a page without the state is a WAF page. */
function wafPage(doc: Document): 'challenge' | 'blocked' | null {
  if (doc.querySelector(CHALLENGE_NODES)) return 'challenge';
  const text = `${doc.title} ${doc.body?.textContent ?? ''}`;
  if (BLOCK_TEXT.test(text)) return 'blocked';
  return CHALLENGE_TEXT.test(text) ? 'challenge' : null;
}

function wafError(kind: 'challenge' | 'blocked', url: string, status?: number): AdapterError {
  const what = kind === 'challenge' ? 'a bot check' : 'a block page';
  return new AdapterError(kind, LIVEAUCTIONEERS_ID, `LiveAuctioneers sent ${what}: ${url}`, {
    status,
  });
}

type Lot = Omit<
  ListingResult,
  'site' | 'kind' | 'url' | 'source' | 'missing' | 'price' | 'variant'
>;

function result(url: string, lot: Lot): ListingResult {
  const r: Omit<ListingResult, 'missing'> = {
    site: LIVEAUCTIONEERS_ID,
    kind: 'auction',
    url,
    ...lot,
    price: null,
    variant: null,
    source: `adapter:${LIVEAUCTIONEERS_ID}`,
  };
  return { ...r, missing: missingFields(r) };
}

function listing(doc: Document, url: string, opts: ParseOptions): ListingResult {
  const state = pageState(doc);
  if (state) return fromState(doc, url, state);
  if (doc.querySelector(MAIN)) return fromMarkup(doc, url, opts);
  const waf = wafPage(doc);
  if (waf) throw wafError(waf, url);
  throw new AdapterError('adapter', LIVEAUCTIONEERS_ID, `No window.__data script in ${url}`);
}

function fromState(doc: Document, url: string, state: Obj): ListingResult {
  const itemId = itemIdOf(new URL(url), state);
  const item = itemId === null ? null : byId(state, 'itemSummary', itemId);
  if (!itemId || !item) throw new Error(`No itemSummary for item ${itemId ?? '(no id in URL)'}`);
  const catalog = byId(state, 'catalog', item.catalogId);
  const currency = currencyCode(item.currency) ?? currencyCode(catalog?.currency);
  const money = (v: number | null): Money | null => (v === null ? null : { amount: v, currency });
  const status = statusOf(item);
  const sold = status === 'closed' && item.isSold === true ? positive(item.salePrice) : null;

  const { roots, all } = readJsonLd(doc);
  const product = pickProduct(roots, url);
  const ld = product ? productFields(product, url, currency) : {};
  const house = clean(item.sellerName) ?? clean(catalog?.sellerName);
  return result(url, {
    listing_id: itemId,
    title: clean(item.title) ?? ld.title ?? null,
    images: images(item, itemId, ld.images ?? []),
    shop: house,
    condition: ld.condition ?? null,
    category: category(all, url) ?? ld.category ?? null,
    auction: {
      kind: kindOf(item),
      house,
      auction_title: clean(item.catalogTitle) ?? clean(catalog?.title),
      lot_number: clean(item.lotNumber),
      starts_at: instant(item.saleStartTs),
      ends_at: endsAt(item),
      tz_assumed: false,
      current_bid: money(sold ?? positive(item.leadingBid)),
      starting_bid: money(positive(item.startPrice)),
      bid_count: count(item.bidCount),
      estimate_low: money(positive(item.lowBidEstimate)),
      estimate_high: money(positive(item.highBidEstimate)),
      buyers_premium_pct: premium(catalog),
      pickup_location: pickup(item.lotLocation),
      status,
      parent_url: parentUrl(doc, url, item.catalogId),
    },
  });
}

const spansOf = (root: Element | null): Element[] =>
  root ? Array.from(root.querySelectorAll('span')) : [];
const textOf = (el: Element | null | undefined): string => clean(el?.textContent) ?? '';

/** Gallery photos of the lot, in photo order, with their size parameters removed. */
function markupImages(main: Element, itemId: string): string[] {
  const seen = new Map<number, string>();
  for (const img of Array.from(main.querySelectorAll('img[src]'))) {
    let u: URL;
    try {
      u = new URL(img.getAttribute('src')!, IMAGE_HOST);
    } catch {
      continue;
    }
    const m = PHOTO.exec(u.pathname);
    if (u.origin !== IMAGE_HOST || !m || m[3] !== itemId || seen.has(Number(m[4]))) continue;
    const q = new URLSearchParams();
    for (const k of ['quality', 'version'])
      if (u.searchParams.has(k)) q.set(k, u.searchParams.get(k)!);
    seen.set(Number(m[4]), `${IMAGE_HOST}${u.pathname}?${q}`);
  }
  return [...seen.entries()].sort((a, b) => a[0] - b[0]).map(([, v]) => v);
}

/** "Ends in: 3hr 42min 41sec" (a Timed+ lot in its last day): now plus the countdown, to the second. */
function countdownEnd(text: string, now: Date): { iso: string; tzAssumed: boolean } | null {
  const unit: Record<string, number> = {
    d: 86400,
    day: 86400,
    hr: 3600,
    h: 3600,
    min: 60,
    m: 60,
    sec: 1,
    s: 1,
  };
  const parts = [...text.matchAll(/(\d+)\s*(days?|d|hr|h|min|m|sec|s)\b/gi)];
  if (!parts.length) return null;
  const seconds = parts.reduce((sum, m) => {
    const key = m[2].toLowerCase();
    return sum + Number(m[1]) * (unit[key] ?? unit[key.replace(/s$/, '')]);
  }, 0);
  const at = new Date(Math.floor(now.getTime() / 1000) * 1000 + seconds * 1000);
  return { iso: at.toISOString().replace('.000Z', 'Z'), tzAssumed: false };
}

/**
 * A hydrated lot page: the state script is gone, so the values come from the rendered lot area.
 * Seen: "The auction starts: <time>" or "Ends: <time>" (Timed+) and "Viewing Lot: <n>" in the
 * navigation line; "Current Bid (<n> bids)" or "Starting Bid" with the amount in the bid panel;
 * "Estimate <low>-<high>"; the house link under `#auction`; "Buyer's Premium" with a rate;
 * "Item located in: <place>" under `#shipping`. Live and timed sales look the same before the
 * sale, so `kind` is known only for Timed+ lots.
 */
function fromMarkup(doc: Document, url: string, opts: ParseOptions): ListingResult {
  const main = doc.querySelector(MAIN)!;
  const itemId = /^\/item\/(\d+)/.exec(new URL(url).pathname)?.[1];
  if (!itemId) throw new Error(`No item id in ${url}`);
  const zone = opts.timeZone ?? hostTimeZone();
  const { roots, all } = readJsonLd(doc);
  const product = pickProduct(roots, url);
  const hint = sharedSymbolHint([...statedCurrencies(all), ...metaCurrencies(metaMap(doc))]);
  const ld = product ? productFields(product, url, hint) : {};
  const money = (text: string): Money | null => {
    const m = moneyAt(text.trim(), hint);
    return m && m.amount > 0 ? { amount: m.amount, currency: m.currency } : null;
  };

  const nav = main.querySelector(NAV);
  const time = nav?.querySelector('time');
  const timeLabel = textOf(time?.parentElement);
  const when = time ? instantAt(textOf(time), zone) : null;
  const starts = /auction starts/i.test(timeLabel) ? when : null;
  const ends = /^Ends in:/i.test(timeLabel)
    ? countdownEnd(textOf(time), opts.now ?? new Date())
    : /^Ends:/i.test(timeLabel)
      ? when
      : null;
  const lotNumber =
    spansOf(nav)
      .map((e) => /^Viewing Lot:\s*(\S+)$/.exec(textOf(e))?.[1])
      .find(Boolean) ??
    /^Lot\s+(\S+)$/.exec(textOf(main.querySelector('label')))?.[1] ??
    null;

  const spans = spansOf(main.querySelector(BID_PANEL));
  const labelAt = spans.findIndex((e) => /^(?:Current|Starting) Bid\b/.test(textOf(e)));
  const label = labelAt < 0 ? '' : textOf(spans[labelAt]);
  const amount =
    spans
      .slice(labelAt + 1)
      .map((e) => money(textOf(e)))
      .find(Boolean) ?? null;
  const bids = /^Current Bid \((\d+) bids?\)/.exec(label);
  const current = label.startsWith('Current Bid') ? amount : null;
  const starting = label.startsWith('Starting Bid') ? amount : null;
  const bidCount = bids ? Number(bids[1]) : starting ? 0 : null;

  const estimate = /^Estimate\s+(.+?)\s*-\s*(.+)$/.exec(
    textOf(spansOf(main).find((e) => /^Estimate\s/.test(textOf(e)))),
  );
  const houseLink = Array.from(doc.querySelectorAll('#auction a[href^="/auctioneer/"]')).find(
    (a) => textOf(a) !== '',
  );
  const org = all.find((n) => typesOf(n).includes('Organization'));
  const house = textOf(houseLink) || clean(org?.name);
  const premiumLabel = Array.from(doc.querySelectorAll('span')).find((e) =>
    /^Buyer'?s Premium$/i.test(textOf(e)),
  );
  const premium = /^(\d+(?:\.\d+)?)%$/.exec(
    textOf(
      premiumLabel?.closest('section')?.querySelector('[data-testid="description-container"]'),
    ),
  );
  const located = /Item located in:\s*(.+)$/.exec(
    textOf(
      spansOf(doc.querySelector('#shipping')).find((e) => /^Item located in:/.test(textOf(e))),
    ),
  );
  const catalog = catalogLink(doc, url);
  const photos = markupImages(main, itemId);

  return result(url, {
    listing_id: itemId,
    title: clean(main.querySelector('h1')?.textContent) ?? ld.title ?? null,
    images: photos.length ? photos : (ld.images ?? []),
    shop: house,
    condition: ld.condition ?? null,
    category: category(all, url) ?? ld.category ?? null,
    auction: {
      kind: ends ? 'timed' : null,
      house,
      auction_title: catalog?.title ?? null,
      lot_number: lotNumber,
      starts_at: starts?.iso ?? null,
      ends_at: ends?.iso ?? null,
      tz_assumed: (starts ?? ends)?.tzAssumed ?? false,
      current_bid: current,
      starting_bid: starting,
      bid_count: bidCount,
      estimate_low: estimate ? money(estimate[1]) : null,
      estimate_high: estimate ? money(estimate[2]) : null,
      buyers_premium_pct: premium ? Number(premium[1]) : null,
      pickup_location: located ? clean(located[1]) : null,
      status: label ? 'open' : null,
      parent_url: catalog?.href ?? null,
    },
  });
}

export const liveauctioneers: SiteAdapter = {
  id: LIVEAUCTIONEERS_ID,
  domains: ['liveauctioneers.com'],
  accepts: (u) => /^\/(?:item\/\d+|price-result\/[^/]+)/.test(u.pathname),
  parse: (doc, url, opts) => listing(doc, url, opts),
  // An ended lot's /item/ URL redirects to /price-result/; the item id stays the saved one.
  async refresh(url: string, fetcher: Fetcher, opts: ParseOptions) {
    let res: FetchResponse;
    try {
      res = await fetcher(url);
    } catch (e) {
      throw new AdapterError('network', LIVEAUCTIONEERS_ID, `Request failed: ${url}`, { cause: e });
    }
    const { status } = res;
    const doc = new DOMParser().parseFromString(await res.text().catch(() => ''), 'text/html');
    const waf = hasState(doc) ? null : wafPage(doc);
    if (waf) throw wafError(waf, url, status);
    if (status === 403 || status === 429) throw wafError('blocked', url, status);
    if (!res.ok)
      throw new AdapterError('http', LIVEAUCTIONEERS_ID, `HTTP ${status}: ${url}`, { status });
    return listing(doc, url, opts);
  },
};

function hasState(doc: Document): boolean {
  return Array.from(doc.querySelectorAll('script:not([src])')).some((s) =>
    STATE_PREFIX.test(s.textContent ?? ''),
  );
}
