// Bidsquare lot pages: bidsquare.com and the auction houses' own sites on the Bidsquare platform
// (bid.centralvaauctions.com; user 2026-10-16). A lot URL is /online-auctions/<house>/<slug>-<id>.
// The server HTML holds every value, so a live page and a fetched one parse the same way:
// - JSON-LD Product: name, one image, offers.availabilityStarts/Ends ("2026-10-18T19:05:00-04:00
//   EDT"). offers.price is not the current bid: it lags the bid widget ($5 next to "Current Bid
//   $10, 2 Bids"), so it is not used.
// - `countDownTimer(start, end, "timer_<id>_<event>", event, type, id, client, label, extended,
//   extendedEnd)` in epoch seconds (public/js/functions.js): the lot's own times. Lots close one
//   after another after the auction end, so the lot end is later than the JSON-LD end. A soft-close
//   extension moves the end to `extendedEnd`. Type 1 is live, 2 timed.
// - #lbl_<id>_<event> "Current Bid" or "Starting Bid", #tcb_<id>_<event> the amount,
//   #tbc_<id>_<event> "2 Bids"; .lot_num "Lot 18100"; a.event-title (auction title and URL);
//   var.atc_organizer (house); .estimate_amount "$6,000 - $8,000"; a[data-zoom-id="lot-image"]
//   (gallery, xl images). A closed lot: "Lot 330" in .sub-heading, the price behind a login.

import {
  missingFields,
  type AuctionInfo,
  type ListingResult,
  type Money,
  type ParseOptions,
} from './listing';
import { moneyAt } from './money';
import { fetchDocument, type Fetcher, type SiteAdapter } from './site';
import { absoluteUrl, clean, readJsonLd, typesOf, type Thing } from './structured';

const ID = 'bidsquare';
const MAX_IMAGES = 40;
const LOT_PATH = /^\/online-auctions\/[^/]+\/[^/]*?-(\d+)\/?$/i;

export function lotIdFromUrl(url: URL): string | null {
  return LOT_PATH.exec(url.pathname)?.[1] ?? null;
}

const text = (el: Element | null | undefined) => clean(el?.textContent);

function isoSeconds(seconds: number): string {
  return new Date(seconds * 1000).toISOString().replace('.000Z', 'Z');
}

/** A JSON-LD time with an offset; a trailing zone name ("EDT") is dropped. */
function isoZoned(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const s = raw.trim().replace(/\s+[A-Z]{2,5}$/, '');
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2})?(?:Z|[+-]\d{2}:?\d{2})$/.test(s)) return null;
  const ms = Date.parse(s);
  return Number.isFinite(ms) ? isoSeconds(Math.floor(ms / 1000)) : null;
}

type Timer = { start: number; end: number; type: number | null };

/** The lot's `countDownTimer` call; the auction header has one too, for another element. */
function lotTimer(doc: Document, lotId: string): Timer | null {
  const call = new RegExp(
    String.raw`countDownTimer\(\s*(\d+)\s*,\s*(\d+)\s*,\s*["']timer_${lotId}_\d+["']\s*,\s*\d+\s*,\s*(\d+)\s*,[^,]*,[^,]*,[^,]*,[^,]*,\s*(\d+)\s*\)`,
  );
  for (const s of Array.from(doc.querySelectorAll('script:not([src])'))) {
    const m = call.exec(s.textContent ?? '');
    if (!m) continue;
    const [start, end, type, extended] = [m[1], m[2], m[3], m[4]].map(Number);
    return { start, end: extended > end ? extended : end, type };
  }
  return null;
}

function product(doc: Document): Thing | null {
  return readJsonLd(doc).all.find((n) => typesOf(n).includes('Product')) ?? null;
}

function offer(node: Thing | null): Thing | null {
  const o = node?.offers;
  const first = Array.isArray(o) ? o[0] : o;
  return first && typeof first === 'object' ? (first as Thing) : null;
}

function images(doc: Document, node: Thing | null, base: string): string[] {
  const out: string[] = [];
  const add = (raw: unknown) => {
    const abs = absoluteUrl(raw, base);
    if (abs && !out.includes(abs)) out.push(abs);
  };
  for (const a of Array.from(doc.querySelectorAll('a[data-zoom-id="lot-image"], a#lot-image')))
    add(a.getAttribute('href'));
  if (!out.length) {
    const img = node?.image;
    for (const i of Array.isArray(img) ? img : [img])
      add(typeof i === 'object' && i ? (i as Thing).url : i);
  }
  return out.slice(0, MAX_IMAGES);
}

function moneyIn(raw: string | null, currency: string | null): Money | null {
  if (!raw) return null;
  const m = moneyAt(raw, currency);
  return m ? { amount: m.amount, currency: m.currency ?? currency } : null;
}

function estimate(doc: Document, currency: string | null): [Money | null, Money | null] {
  const raw =
    text(doc.querySelector('.estimate_amount span')) ?? text(doc.querySelector('.estimate_amount'));
  if (!raw) return [null, null];
  const [low, high] = raw.split(/\s+-\s+/);
  return [moneyIn(low ?? null, currency), moneyIn(high ?? null, currency)];
}

function house(doc: Document): string | null {
  const organizer = text(doc.querySelector('var.atc_organizer'));
  if (organizer) return organizer;
  const by = text(doc.querySelector('a[href*="/auction-house/"]'));
  return by ? by.replace(/^by\s+/i, '') : null;
}

export function parse(doc: Document, url: string, opts: ParseOptions = {}): ListingResult {
  const now = (opts.now ?? new Date()).getTime();
  const lotId = lotIdFromUrl(new URL(url));
  const node = product(doc);
  const o = offer(node);
  const currency = clean(o?.priceCurrency)?.toUpperCase() ?? null;

  const timer = lotId ? lotTimer(doc, lotId) : null;
  const starts = timer ? isoSeconds(timer.start) : isoZoned(o?.availabilityStarts);
  const ends = timer ? isoSeconds(timer.end) : isoZoned(o?.availabilityEnds);

  const widget = (prefix: string) =>
    lotId ? text(doc.querySelector(`[id^="${prefix}_${lotId}_"]`)) : null;
  const label = widget('lbl');
  const amount = moneyIn(widget('tcb'), currency);
  const starting = /\bstarting\s+bid\b/i.test(label ?? '');
  const bids = /(\d[\d,]*)\s+bids?\b/i.exec(widget('tbc') ?? '');
  const [low, high] = estimate(doc, currency);
  const lot = Array.from(doc.querySelectorAll('.lot_num, .sub-heading span'))
    .map((el) => /^lot\s+(\S+)/i.exec(text(el) ?? '')?.[1])
    .find(Boolean);
  const event = doc.querySelector('a.event-title');
  // A closed lot has no timer; the auction header still says "Live" or "Timed Auction".
  const type = text(doc.querySelector('.auction-type, .main_auc_detail > span'));
  const kind =
    timer?.type === 1 || (!timer && /^live\b/i.test(type ?? ''))
      ? 'live'
      : timer?.type === 2 || (!timer && /^timed\b/i.test(type ?? ''))
        ? 'timed'
        : null;
  const endMs = ends ? Date.parse(ends) : NaN;

  const auction: AuctionInfo = {
    kind,
    house: house(doc),
    auction_title: text(event),
    lot_number: lot ?? null,
    starts_at: starts,
    ends_at: ends,
    tz_assumed: false,
    current_bid: starting ? null : amount,
    starting_bid: starting ? amount : null,
    bid_count: bids ? Number(bids[1].replace(/,/g, '')) : starting ? 0 : null,
    estimate_low: low,
    estimate_high: high,
    buyers_premium_pct: null,
    pickup_location: null,
    status: Number.isFinite(endMs) ? (now >= endMs ? 'closed' : 'open') : null,
    parent_url: absoluteUrl(event?.getAttribute('href'), url),
  };
  const r: Omit<ListingResult, 'missing'> = {
    site: ID,
    kind: 'auction',
    url,
    listing_id: lotId,
    title: clean(node?.name) ?? text(doc.querySelector('h1')),
    images: images(doc, node, url),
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

export async function refresh(
  url: string,
  fetcher: Fetcher,
  opts: ParseOptions = {},
): Promise<ListingResult> {
  const now = opts.now ?? new Date();
  return parse(await fetchDocument(fetcher, ID, url), url, { ...opts, now });
}

export const bidsquare: SiteAdapter = {
  id: ID,
  domains: ['bidsquare.com', 'centralvaauctions.com'],
  accepts: (u) => lotIdFromUrl(u) !== null,
  parse,
  refresh,
};
