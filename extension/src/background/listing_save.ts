// "Save item" (SHOP-01, DEC-06, TEST-06): the event page reads the page HTML through the menu
// click's activeTab, runs the adapter registry on a DOMParser document, and writes the item,
// product_details and the auction_details create in one transaction. The rows follow SaverCore
// `ListingRows.swift` field by field. A value the page did not give stays absent, so every client
// shows "Unknown". A page that cannot be read, a bot check or a block page still saves the item.
// Corrections go to `auction_details.user_overrides` (05: refresh never writes them) or, for a
// product, to its `product_details` column.
import {
  AdapterError,
  match as matchSite,
  parse as parseListing,
  type ListingResult,
  type Money,
} from '../adapters';
import type { FieldType, ListingField, ListingProblem, ListingView } from '../content/hud/types';
import type { Account } from '../sync/engine';

type Json = Record<string, unknown>;
type Site = ListingResult['site'];

export const AUCTION_SITES: ReadonlySet<Site> = new Set([
  'hibid',
  'liveauctioneers',
  'proxibid',
  'bidsquare',
  'bidwrangler',
]);

/** The keys a user can correct, per item type, with their value type. */
export const AUCTION_FIELDS: Readonly<Record<string, FieldType>> = {
  current_bid: 'money',
  bid_count: 'int',
  ends_at: 'time',
  starts_at: 'time',
  lot_number: 'text',
  pickup_location: 'text',
};
export const PRODUCT_FIELDS: Readonly<Record<string, FieldType>> = { price: 'money', shop: 'text' };
/** `user_overrides` keys whose observed value is an `observed_*` column. */
const OBSERVED: Readonly<Record<string, string>> = {
  current_bid: 'observed_current_bid',
  bid_count: 'observed_bid_count',
  ends_at: 'observed_ends_at',
  starts_at: 'observed_starts_at',
};
const TEXT_MAX = 500;

export interface PageRead {
  result: ListingResult | null;
  /** The adapter that matches the URL, else generic. */
  site: Site;
  problem: ListingProblem | null;
}

function text(value: string | null | undefined): string | null {
  const v = value?.trim();
  return v ? v : null;
}

/** The adapter's ISO 8601 text in the wire form; null when it is not a time. */
function wireTime(value: string | null | undefined): string | null {
  if (!value) return null;
  const t = Date.parse(value);
  return Number.isNaN(t) ? null : new Date(t).toISOString();
}

function put(out: Json, key: string, value: unknown): void {
  if (value !== null && value !== undefined) out[key] = value;
}

export function itemType(read: PageRead): 'product' | 'auction' {
  return read.result?.kind ?? (AUCTION_SITES.has(read.site) ? 'auction' : 'product');
}

/** `refresh_capability` from the capability table in 05. */
export function refreshCapability(site: Site): string | null {
  if (AUCTION_SITES.has(site)) return 'unattended';
  return site === 'amazon' ? 'visit_only' : null;
}

export function productRow(read: PageRead): Json {
  const r = read.result;
  const out: Json = { site: r?.site ?? read.site };
  if (!r) return out;
  put(out, 'listing_id', text(r.listing_id));
  put(out, 'shop', text(r.shop));
  if (r.price) {
    out.price = r.price.amount;
    put(out, 'currency', text(r.price.currency));
  }
  put(out, 'condition', text(r.condition));
  put(out, 'variant', text(r.variant));
  put(out, 'category', text(r.category));
  return out;
}

/**
 * The auction_details create of a capture: descriptive fields and `observed_*`, which a client
 * may write only in the create (02). Without a read the row holds the status and capability.
 */
export function auctionCreate(read: PageRead, observedAt: Date): Json {
  const a = read.result?.auction ?? null;
  const out: Json = {};
  put(out, 'refresh_capability', refreshCapability(read.result?.site ?? read.site));
  if (!a) {
    out.observed_status = 'unknown';
    return out;
  }
  put(out, 'kind', a.kind);
  put(out, 'house', text(a.house));
  put(out, 'house_color', text(a.house_color));
  put(out, 'auction_title', text(a.auction_title));
  put(out, 'lot_number', text(a.lot_number));
  put(out, 'parent_url', text(a.parent_url));
  put(out, 'pickup_location', text(a.pickup_location));
  put(out, 'buyers_premium_pct', a.buyers_premium_pct);
  put(out, 'estimate_low', a.estimate_low?.amount);
  put(out, 'estimate_high', a.estimate_high?.amount);
  const amounts: (Money | null)[] = [
    a.current_bid,
    a.starting_bid,
    a.estimate_low,
    a.estimate_high,
  ];
  put(out, 'currency', text(amounts.find((m) => m?.currency)?.currency));
  const starts = wireTime(a.starts_at);
  const ends = wireTime(a.ends_at);
  put(out, 'observed_starts_at', starts);
  put(out, 'observed_ends_at', ends);
  if (starts || ends) out.observed_tz_assumed = a.tz_assumed;
  put(out, 'observed_current_bid', a.current_bid?.amount);
  put(out, 'observed_starting_bid', a.starting_bid?.amount);
  put(out, 'observed_bid_count', a.bid_count);
  out.observed_status = a.status ?? 'unknown';
  out.observed_at = observedAt.toISOString();
  out.observed_by = 'capture';
  return out;
}

/** Reads and parses the tab's top document. The save never waits for a page that cannot be read. */
export async function readListing(tab: browser.tabs.Tab, now: Date): Promise<PageRead> {
  const url = tab.url ?? '';
  const site: Site = matchSite(url) ?? 'generic';
  let html: unknown;
  try {
    const [injection] = await browser.scripting.executeScript({
      target: { tabId: tab.id! },
      func: () => document.documentElement.outerHTML,
    });
    html = injection?.result;
  } catch {
    return { result: null, site, problem: 'no_access' };
  }
  if (typeof html !== 'string') return { result: null, site, problem: 'no_access' };
  try {
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
    return { result: parseListing(doc, url, { now, timeZone }), site, problem: null };
  } catch (error) {
    const code = error instanceof AdapterError ? error.code : null;
    const problem = code === 'challenge' || code === 'blocked' ? code : 'failed';
    return { result: null, site, problem };
  }
}

/** The detail rows of a new listing item. Runs inside the caller's transaction. */
export async function writeListing(
  account: Account,
  itemId: string,
  read: PageRead,
  observedAt: Date,
): Promise<void> {
  await account.write('product_details', itemId, productRow(read));
  if (itemType(read) === 'auction') {
    await account.write('auction_details', itemId, auctionCreate(read, observedAt));
  }
}

function money(value: unknown): number | null {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

/** The HUD's listing block: effective values with "edited" marks. */
export async function listingView(
  account: Account,
  itemId: string,
  problem: ListingProblem | null = null,
): Promise<ListingView | null> {
  const item = await account.store.row('items', itemId);
  const product: Json = (await account.store.row('product_details', itemId)) ?? {};
  if (item?.type === 'auction') {
    const auction: Json = (await account.store.row('auction_details', itemId)) ?? {};
    const overrides = (auction.user_overrides as Json | null) ?? {};
    const currency = (auction.currency as string | null) ?? null;
    const keys = Object.keys(AUCTION_FIELDS).filter(
      (k) => k !== 'starts_at' || auction.kind === 'live' || auction.observed_starts_at != null,
    );
    const fields = keys.map((key): ListingField => {
      const type = AUCTION_FIELDS[key];
      const edited = key in overrides;
      const observed = auction[OBSERVED[key] ?? key] ?? null;
      const raw = edited ? overrides[key] : observed;
      const field: ListingField = {
        key,
        type,
        value: type === 'money' || type === 'int' ? money(raw) : ((raw as string | null) ?? null),
        edited,
      };
      if (type === 'money') field.currency = currency;
      if (type === 'time') field.tzAssumed = !edited && auction.observed_tz_assumed === true;
      return field;
    });
    return { fields, problem };
  }
  if (item?.type === 'product') {
    return {
      fields: [
        {
          key: 'price',
          type: 'money',
          value: money(product.price),
          currency: (product.currency as string | null) ?? null,
        },
        { key: 'shop', type: 'text', value: (product.shop as string | null) ?? null },
      ],
      problem,
    };
  }
  return null;
}

/** A checked correction value in the wire form; throws on a value of the wrong type. */
export function correctionValue(type: FieldType, value: unknown): string | number {
  if (type === 'time') {
    const t = typeof value === 'string' ? Date.parse(value) : NaN;
    if (Number.isNaN(t)) throw new Error('invalid time');
    return new Date(t).toISOString();
  }
  if (type === 'money' || type === 'int') {
    const n = typeof value === 'number' ? value : Number(value);
    if (!Number.isFinite(n) || n < 0 || n > 1e12) throw new Error('invalid number');
    if (type === 'int') {
      if (!Number.isInteger(n)) throw new Error('invalid count');
      return n;
    }
    return Math.round(n * 100) / 100;
  }
  const v = typeof value === 'string' ? value.trim() : '';
  if (!v || v.length > TEXT_MAX) throw new Error('invalid text');
  return v;
}

/** Stores a user correction. Auctions: `user_overrides.<key>`; products: the column. */
export async function correctListing(
  account: Account,
  itemId: string,
  key: string,
  value: unknown,
): Promise<void> {
  const item = await account.store.row('items', itemId);
  if (item?.type === 'auction' && key in AUCTION_FIELDS) {
    const v = correctionValue(AUCTION_FIELDS[key], value);
    await account.write('auction_details', itemId, { user_overrides: { [key]: v } });
  } else if (item?.type === 'product' && key in PRODUCT_FIELDS) {
    const v = correctionValue(PRODUCT_FIELDS[key], value);
    await account.write('product_details', itemId, { [key]: v });
  } else {
    throw new Error('field cannot be corrected');
  }
}
