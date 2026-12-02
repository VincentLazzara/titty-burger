// Generic listing parser (WP-2.13): any product or auction page yields what it honestly can.
// Sources per field, highest first: JSON-LD, microdata, OpenGraph, then page heuristics.
// Values must agree: when one source gives several different values, the field stays unknown.

import { hostTimeZone, instantAt, instantFromMachine, type Instant } from './datetime';
import {
  missingFields,
  type AuctionInfo,
  type ListingResult,
  type Money,
  type ParseOptions,
} from './listing';
import { moneyAt, sharedSymbolHint, type MoneyMatch } from './money';
import {
  absoluteUrl,
  breadcrumbCategory,
  clean,
  joinCrumbs,
  metaCurrencies,
  metaMap,
  microdataProduct,
  ogFields,
  pickProduct,
  productFields,
  readJsonLd,
  statedCurrencies,
  type Fields,
} from './structured';

export const GENERIC_ID = 'generic';

const BLOCK = new Set(
  (
    'address article aside blockquote caption dd details dialog div dl dt fieldset figcaption figure form ' +
    'h1 h2 h3 h4 h5 h6 header hgroup hr li main ol p pre section summary table tbody td tfoot th thead tr ul button label option'
  ).split(' '),
);
const SKIP = new Set(
  'script style noscript template svg head iframe object select canvas nav footer'.split(' '),
);
const RELATED =
  /related|recommend|similar|also[-_ ]?(?:viewed|bought|like)|upsell|cross-?sell|(?:more|other)[-_ ]?(?:lots|items|products)|you[-_ ]?may/i;
const END_ATTR =
  /^data-(?:auction-|lot-|bidding-)?(?:end|ends|close|closes|closing)(?:[-_]?(?:at|time|date|datetime|ts|timestamp|utc))?$/i;
const START_ATTR =
  /^data-(?:auction-|lot-|bidding-)?(?:start|starts|open|opens)(?:[-_]?(?:at|time|date|datetime|ts|timestamp|utc))?$/i;

type Page = { lines: string[]; endAttrs: string[]; startAttrs: string[] };

function hidden(el: Element): boolean {
  if (el.hasAttribute('hidden') || el.getAttribute('aria-hidden') === 'true') return true;
  return /display\s*:\s*none|visibility\s*:\s*hidden/i.test(el.getAttribute('style') ?? '');
}

const marker = (el: Element) => `${el.getAttribute('class') ?? ''} ${el.getAttribute('id') ?? ''}`;

/**
 * Visible page text as lines (block elements end a line). Skips navigation, footers and blocks
 * of related items. A <time datetime> contributes its machine-readable value.
 */
function readPage(doc: Document): Page {
  const page: Page = { lines: [], endAttrs: [], startAttrs: [] };
  let cur = '';
  const flush = () => {
    const t = cur.replace(/[\s\u00a0\u202f]+/g, ' ').trim();
    if (t) page.lines.push(t);
    cur = '';
  };
  const visit = (node: Node, depth: number) => {
    if (node.nodeType === 3) {
      cur += node.nodeValue ?? '';
      return;
    }
    if (node.nodeType !== 1 || depth > 400) return;
    const el = node as Element;
    const tag = el.tagName.toLowerCase();
    if (SKIP.has(tag) || hidden(el) || RELATED.test(marker(el))) return;
    for (const a of Array.from(el.attributes)) {
      if (END_ATTR.test(a.name)) page.endAttrs.push(a.value);
      else if (START_ATTR.test(a.name)) page.startAttrs.push(a.value);
    }
    const datetime = tag === 'time' ? (el.getAttribute('datetime') ?? '') : '';
    if (/\d{4}-\d{2}-\d{2}[T ]\d/.test(datetime)) {
      cur += ` ${datetime} `;
      return;
    }
    if (tag === 'br') return flush();
    if (tag === 'input' && /^(submit|button)$/i.test(el.getAttribute('type') ?? '')) {
      flush();
      cur = el.getAttribute('value') ?? '';
      return flush();
    }
    const block = BLOCK.has(tag);
    if (block) flush();
    for (const child of Array.from(el.childNodes)) visit(child, depth + 1);
    if (block) flush();
  };
  visit(doc.body ?? doc.documentElement, 0);
  flush();
  return page;
}

// ---- labelled values in page lines

type Hit = { rest: string };

/** Text after each match of `label`; when the label ends its line, the next line. */
function hits(lines: string[], label: string): Hit[] {
  const re = new RegExp(String.raw`(?:^|[^\w])(?:${label})`, 'gi');
  const out: Hit[] = [];
  lines.forEach((line, i) => {
    for (const m of line.matchAll(re)) {
      const rest = line
        .slice((m.index ?? 0) + m[0].length)
        .replace(/^(?:[\s:=–—-]|on\b|at\b)+/i, '');
      out.push({ rest: rest === '' && i + 1 < lines.length ? lines[i + 1] : rest });
    }
  });
  return out;
}

/** Text after "Label:", or the next line when the line is only the label. */
function textHits(lines: string[], label: string): string[] {
  const inline = new RegExp(String.raw`(?:^|[|·•]\s*)(?:${label})\s*:\s*(.+)$`, 'i');
  const alone = new RegExp(String.raw`^(?:${label})\s*:?$`, 'i');
  const out: string[] = [];
  lines.forEach((line, i) => {
    let value = alone.test(line) ? lines[i + 1] : inline.exec(line)?.[1];
    if (!value) return;
    value = value.split(/\s+[|·•]\s+/)[0].trim();
    if (value && value.length <= 150 && !value.endsWith(':')) out.push(value);
  });
  return out;
}

function agree<T>(values: T[]): T | null | undefined {
  if (values.length === 0) return undefined;
  return new Set(values.map((v) => JSON.stringify(v))).size === 1 ? values[0] : null;
}

const moneyOnly = (m: MoneyMatch): Money => ({ amount: m.amount, currency: m.currency });

function moneyHits(lines: string[], label: string, hint: string | null): Money | null | undefined {
  const values: Money[] = [];
  for (const h of hits(lines, label)) {
    const m = moneyAt(h.rest, hint);
    if (m) values.push(moneyOnly(m));
  }
  return agree(values);
}

function instantHits(lines: string[], label: string, zone: string): Instant | null | undefined {
  const values: Instant[] = [];
  for (const h of hits(lines, label)) {
    const t = instantAt(h.rest, zone);
    if (t) values.push(t);
  }
  return agree(values);
}

function patternValues(lines: string[], patterns: RegExp[]): string[] {
  const out: string[] = [];
  for (const line of lines)
    for (const p of patterns) for (const m of line.matchAll(p)) out.push(m[1]);
  return out;
}

const L = {
  currentBid: String.raw`\b(?:current|high(?:est)?|winning|leading|top)\s+bid\b(?:\s+amount)?`,
  startingBid: String.raw`\b(?:starting|opening|start)\s+(?:bid|price)\b`,
  estimate: String.raw`\b(?:estimate|est\.)(?!\w)`,
  ends: String.raw`\b(?:(?:auction|lot|bidding|sale)\s+)?(?:(?:end|close|closing)\s+(?:date|time)(?:\s*\/\s*time)?|ends?|ending|closes?|closing)\b`,
  starts: String.raw`\b(?:(?:auction|lot|bidding|sale)\s+)?(?:(?:start|opening)\s+(?:date|time)(?:\s*\/\s*time)?|starts?|starting|opens?|begins?|beginning)\b`,
  house: String.raw`auctioneer|auction\s+house|auction\s+company|auctioned\s+by|hosted\s+by|presented\s+by`,
  auctionTitle: String.raw`auction|auction\s+(?:title|name)|sale\s+(?:title|name)`,
  pickup: String.raw`pick-?\s?up(?:\s+(?:location|address))?|item\s+location|location`,
  seller: String.raw`sold\s+by|seller`,
  condition: String.raw`condition`,
  sku: String.raw`sku|item\s+(?:number|no\.?|#)|product\s+code`,
};

const BID_COUNT = [
  /(?:^|[^\w$€£¥.,])(\d[\d,]*)\s+bids\b/gi,
  /(?:^|[^\w$€£¥.,])(1)\s+bid\b(?!\s*(?:increment|step|amount))/gi,
];
const BID_COUNT_LABEL = String.raw`bids|bid\s+count|number\s+of\s+bids|total\s+bids`;
const PREMIUM = [
  /buyer['’]?s['’]?\s+premium\D{0,20}?(\d{1,2}(?:\.\d+)?)\s*%/gi,
  /(\d{1,2}(?:\.\d+)?)\s*%\s*buyer['’]?s['’]?\s+premium/gi,
];
const LOT = [
  /\blot\s*(?:#|no\.?|number|num\.?|nr\.?)\s*:?\s*([A-Z]?\d[A-Z0-9-]*)/gi,
  /^lot\s+([A-Z]?\d[A-Z0-9-]*)\b/gi,
];
const CLOSED =
  /\b(?:lot|auction|bidding|item|sale)\s+(?:has\s+|is\s+)?(?:closed|ended|over)\b|\bsold\s+for\b|\bthis\s+(?:lot|auction|item)\s+(?:has\s+)?(?:closed|ended)\b/i;
const OPEN = /\b(?:place|submit|enter)\s+(?:a\s+|your\s+|max(?:imum)?\s+)?bid\b|\bbid\s+now\b/i;
// Bid wording marks an auction. "Live auction" alone does not: a shop page can mention one.
const AUCTION_SIGNAL = new RegExp(
  [
    L.currentBid,
    String.raw`\b(?:starting|opening)\s+bid\b`,
    String.raw`\d\s+bids\b`,
    String.raw`buyer['’]?s['’]?\s+premium`,
    OPEN.source,
    String.raw`\bno\s+bids\b`,
  ].join('|'),
  'i',
);
const SHARED_CODES = /\b(USD|CAD|AUD|NZD|HKD|SGD|MXN|TWD|JPY|CNY|SEK|NOK|DKK|ISK)\b/g;

function count(raw: string): number | null {
  const n = Number(raw.replace(/,/g, ''));
  return Number.isSafeInteger(n) ? n : null;
}

function estimate(lines: string[], hint: string | null): { low: Money | null; high: Money | null } {
  const pairs: [Money, Money][] = [];
  for (const h of hits(lines, L.estimate)) {
    const low = moneyAt(h.rest, hint);
    if (!low) continue;
    const sep = /^\s*(?:-|–|—|to)\s*/i.exec(h.rest.slice(low.length));
    if (!sep) continue; // a single figure is not a range
    const high = moneyAt(h.rest.slice(low.length + sep[0].length), hint);
    if (!high) continue;
    const highCurrency = high.marked ? high.currency : low.currency;
    pairs.push([moneyOnly(low), { amount: high.amount, currency: highCurrency }]);
  }
  const pair = agree(pairs);
  return { low: pair?.[0] ?? null, high: pair?.[1] ?? null };
}

function auctionInfo(
  page: Page,
  lines: string[],
  fields: Fields[],
  zone: string,
  hint: string | null,
): AuctionInfo {
  const pick = <T>(...values: (T | null | undefined)[]): T | null => {
    for (const v of values) if (v !== undefined) return v;
    return null;
  };
  const machine = (raws: (string | null | undefined)[]) =>
    agree(
      raws
        .flatMap((r) => (r ? [instantFromMachine(r, zone)] : []))
        .filter((t): t is Instant => !!t),
    );
  const starts = pick(
    machine(fields.map((f) => f.startsAt)),
    machine(page.startAttrs),
    instantHits(lines, L.starts, zone),
  );
  const ends = pick(
    machine(fields.map((f) => f.endsAt)),
    machine(page.endAttrs),
    instantHits(lines, L.ends, zone),
  );
  const est = estimate(lines, hint);
  const text = lines.join('\n');
  const timed = /\btimed\s+(?:online\s+)?auction\b/i.test(text);
  const live = /\blive\s+(?:online\s+)?auction\b|\blive\s+bidding\b|\bwebcast\b/i.test(text);
  const closed = CLOSED.test(text);
  const open = OPEN.test(text);
  const bidCounts = [
    ...patternValues(lines, BID_COUNT),
    ...textHits(lines, BID_COUNT_LABEL).flatMap((v) => /^\(?(\d[\d,]*)\)?$/.exec(v)?.[1] ?? []),
    ...(/\bno\s+bids\b/i.test(text) ? ['0'] : []),
  ].map(count);
  const premium = patternValues(lines, PREMIUM).map(Number);
  const seller = pick(...fields.map((f) => f.seller));
  return {
    kind: timed === live ? null : timed ? 'timed' : 'live',
    house: pick(agree(textHits(lines, L.house)), seller),
    auction_title: pick(agree(textHits(lines, L.auctionTitle))),
    lot_number: pick(agree(patternValues(lines, LOT))),
    starts_at: starts?.iso ?? null,
    ends_at: ends?.iso ?? null,
    tz_assumed: !!(starts?.tzAssumed || ends?.tzAssumed),
    current_bid: pick(moneyHits(lines, L.currentBid, hint)),
    starting_bid: pick(moneyHits(lines, L.startingBid, hint)),
    bid_count: pick(agree(bidCounts)),
    estimate_low: est.low,
    estimate_high: est.high,
    buyers_premium_pct: pick(agree(premium)),
    pickup_location: pick(agree(textHits(lines, L.pickup))),
    status: closed === open ? null : closed ? 'closed' : 'open',
    parent_url: null,
  };
}

// ---- product heuristics

const PRICE_CLASS = /price/i;
const NOT_PRICE =
  /old|was|orig|compare|list|strike|regular|msrp|rrp|save|saving|discount|unit|per-|ship|range|from|before|crossed|label/i;

/** One price when every price-marked element agrees; strike-through and related items excluded. */
function heuristicPrice(
  doc: Document,
  lines: string[],
  hint: string | null,
): Money | null | undefined {
  const values: Money[] = [];
  for (const el of Array.from(
    doc.querySelectorAll('[class*="price" i], [id*="price" i], [itemprop="price"]'),
  )) {
    const mark = marker(el);
    if (
      el.getAttribute('itemprop') !== 'price' &&
      (!PRICE_CLASS.test(mark) || NOT_PRICE.test(mark))
    )
      continue;
    if (el.closest('del, s, strike, nav, footer, [hidden], [aria-hidden="true"]')) continue;
    let ancestor: Element | null = el;
    while (ancestor && !RELATED.test(marker(ancestor))) ancestor = ancestor.parentElement;
    if (ancestor) continue;
    const raw =
      (el.getAttribute('itemprop') === 'price' ? el.getAttribute('content') : null) ??
      el.textContent ??
      '';
    const t = raw.replace(/[\s\u00a0\u202f]+/g, ' ').trim();
    if (t.length > 40) continue;
    const rest = t.replace(/^(?:(?:our|your|sale|now|only|special)\s+)*(?:price)?\s*:?\s*/i, '');
    const m = moneyAt(rest, hint);
    if (m && (m.marked || el.hasAttribute('content')) && /^\s*\*?$/.test(rest.slice(m.length)))
      values.push(moneyOnly(m));
  }
  for (const v of textHits(lines, String.raw`(?:(?:our|your|sale|now|special)\s+)?price`)) {
    const m = moneyAt(v, hint);
    if (m?.marked) values.push(moneyOnly(m));
  }
  return agree(values);
}

const GALLERY =
  /gallery|carousel|slider|slideshow|swiper|thumbnails?|product[-_]?(?:image|photo|media)|lot[-_]?(?:image|photo)|photos|zoom/i;
const NOT_IMAGE = /logo|icon|sprite|spinner|placeholder|loading|blank|pixel|spacer|avatar|badge/i;
const IMAGE_FILE = /\.(?:jpe?g|png|webp|gif|avif)(?:[?#]|$)/i;

function largestSrcset(srcset: string | null): string | null {
  if (!srcset) return null;
  let best: string | null = null;
  let bestW = -1;
  for (const part of srcset.split(/,\s+/)) {
    const [u, d] = part.trim().split(/\s+/);
    const w = d ? parseFloat(d) * (d.endsWith('x') ? 1000 : 1) : 0;
    if (u && w > bestW) [best, bestW] = [u, w];
  }
  return best;
}

function imageUrl(img: Element, base: string): string | null {
  const link = img.closest('a[href]')?.getAttribute('href') ?? null;
  const candidates = [
    ...[
      'data-zoom-image',
      'data-zoom-src',
      'data-large-image',
      'data-large',
      'data-full',
      'data-full-src',
      'data-original',
      'data-hires',
    ].map((a) => img.getAttribute(a)),
    link && IMAGE_FILE.test(link) ? link : null,
    largestSrcset(img.getAttribute('data-srcset') ?? img.getAttribute('srcset')),
    img.getAttribute('data-src'),
    img.getAttribute('src'),
  ];
  for (const c of candidates) {
    const u = absoluteUrl(c, base);
    if (u && !/\.svg(?:[?#]|$)/i.test(u) && !NOT_IMAGE.test(u)) return u;
  }
  return null;
}

/** Images inside gallery containers or with zoom attributes, outside related-item blocks. */
function galleryImages(doc: Document, base: string): string[] {
  const out: string[] = [];
  for (const img of Array.from(
    doc.querySelectorAll('img, [data-zoom-image], [data-large-image]'),
  )) {
    let inGallery = img.hasAttribute('data-zoom-image') || img.hasAttribute('data-large-image');
    let related = false;
    let depth = 0;
    for (let a: Element | null = img; a; a = a.parentElement, depth++) {
      const mark = marker(a);
      if (RELATED.test(mark) || /^(nav|footer)$/i.test(a.tagName)) related = true;
      if (depth <= 6 && GALLERY.test(mark)) inGallery = true;
    }
    if (!inGallery || related || hidden(img)) continue;
    const w = Number(img.getAttribute('width'));
    const h = Number(img.getAttribute('height'));
    if ((w > 0 && w < 50) || (h > 0 && h < 50)) continue;
    const u = imageUrl(img, base);
    if (u && !out.includes(u)) out.push(u);
  }
  return out;
}

const SIZE_PARAM =
  /^(?:w|h|width|height|wid|hei|imwidth|size|sz|s|f|resize|quality|qlt|q|fit|crop|dpr|format|fm|auto)$/i;

function sizeless(u: string): { key: string; width: number } {
  const x = new URL(u);
  const p = x.searchParams;
  const width = Number(p.get('width') ?? p.get('w') ?? p.get('wid') ?? p.get('imwidth')) || 0;
  for (const k of [...x.searchParams.keys()]) if (SIZE_PARAM.test(k)) x.searchParams.delete(k);
  x.hash = '';
  return { key: x.href, width };
}

/** One URL per picture: the same file at several widths keeps the widest, in first-seen order. */
function oneSizeEach(urls: string[]): string[] {
  const best = new Map<string, { url: string; width: number }>();
  for (const url of urls) {
    const { key, width } = sizeless(url);
    const cur = best.get(key);
    if (!cur || width > cur.width) best.set(key, { url, width });
  }
  return [...best.values()].map((v) => v.url);
}

function domBreadcrumb(doc: Document, title: string | null): string | undefined {
  const bc = doc.querySelector('[aria-label*="breadcrumb" i], [class*="breadcrumb" i]');
  if (!bc) return undefined;
  let items: Element[] = Array.from(bc.querySelectorAll('li'));
  if (items.length === 0) items = Array.from(bc.querySelectorAll('a'));
  return joinCrumbs(
    items.map((e) => clean(e.textContent)),
    title,
  );
}

function baseUrl(doc: Document, url: string): string {
  const href = doc.querySelector('base[href]')?.getAttribute('href');
  try {
    return href ? new URL(href, url).href : url;
  } catch {
    return url;
  }
}

function first<T>(...values: (T | null | undefined)[]): T | null {
  for (const v of values) if (v !== undefined) return v;
  return null;
}

/**
 * Parses a product or auction page. `url` is the page address; relative links resolve against it
 * (or the page's <base>), never against the document's baseURI, which is the extension URL for a
 * DOMParser document in the event page.
 */
export function parse(doc: Document, url: string, opts: ParseOptions = {}): ListingResult {
  const zone = opts.timeZone ?? hostTimeZone();
  const base = baseUrl(doc, url);
  const ld = readJsonLd(doc);
  const meta = metaMap(doc);
  const page = readPage(doc);
  const lines = page.lines;
  const microCurrencies = Array.from(doc.querySelectorAll('[itemprop="priceCurrency"]')).map(
    (e) => e.getAttribute('content') ?? e.textContent ?? '',
  );
  const textCodes = lines.flatMap((l) => Array.from(l.matchAll(SHARED_CODES), (m) => m[1]));
  const hint = sharedSymbolHint([
    ...statedCurrencies(ld.all),
    ...microCurrencies.map((c) => c.trim().toUpperCase()),
    ...metaCurrencies(meta),
    ...textCodes,
  ]);

  const ldNode = pickProduct(ld.roots, url);
  const mdNode = microdataProduct(doc, base);
  const sources: Fields[] = [
    ldNode ? productFields(ldNode, base, hint) : {},
    mdNode ? productFields(mdNode, base, hint) : {},
  ];
  const og = ogFields(meta, base, hint);
  const all = [...sources, og];

  const h1s = Array.from(doc.querySelectorAll('h1')).filter((h) => !hidden(h));
  const title = first(
    ...all.map((f) => f.title),
    h1s.length === 1 ? clean(h1s[0].textContent) : undefined,
    clean(doc.title),
  );
  const kind = AUCTION_SIGNAL.test(lines.join('\n')) ? 'auction' : 'product';

  let images = oneSizeEach([
    ...sources.flatMap((f) => f.images ?? []),
    ...galleryImages(doc, base),
  ]);
  if (images.length === 0) images = oneSizeEach(og.images ?? []);

  const result: Omit<ListingResult, 'missing'> = {
    site: 'generic',
    kind,
    url,
    listing_id: first(
      ...all.map((f) => f.listingId),
      agree(
        textHits(lines, L.sku)
          .map((v) => v.split(' ')[0])
          .filter((v) => /\d/.test(v)),
      ),
    ),
    title,
    images: images.slice(0, 40),
    price: first(
      ...all.map((f) => f.price),
      kind === 'product' ? heuristicPrice(doc, lines, hint) : undefined,
    ),
    shop: first(
      ...sources.map((f) => f.seller),
      agree(textHits(lines, L.seller)),
      clean(meta.get('og:site_name')?.[0]) ?? undefined,
    ),
    condition: first(...all.map((f) => f.condition), agree(textHits(lines, L.condition))),
    variant: first(...all.map((f) => f.variant)),
    category: first(
      ...all.map((f) => f.category),
      breadcrumbCategory(ld.all, title),
      domBreadcrumb(doc, title),
    ),
    auction: kind === 'auction' ? auctionInfo(page, lines, sources, zone, hint) : null,
    source: `adapter:${GENERIC_ID}`,
  };
  return { ...result, missing: missingFields(result) };
}
