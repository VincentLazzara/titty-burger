// ListingResult per tools/fixtures/listing-schema.json. The bundle runs in content scripts,
// DOMParser documents in the event page and WKWebView, so this code uses only DOM and JS built-ins.

export type Money = { amount: number; currency: string | null };

export type AuctionInfo = {
  kind: 'timed' | 'live' | null;
  house: string | null;
  /** The house's brand color (`#rrggbb`), where the platform states one (BidWrangler). */
  house_color?: string | null;
  auction_title: string | null;
  lot_number: string | null;
  starts_at: string | null;
  ends_at: string | null;
  tz_assumed: boolean;
  current_bid: Money | null;
  starting_bid: Money | null;
  bid_count: number | null;
  estimate_low: Money | null;
  estimate_high: Money | null;
  buyers_premium_pct: number | null;
  pickup_location: string | null;
  status: 'open' | 'closing' | 'closed' | null;
  parent_url: string | null;
};

export type ListingResult = {
  site:
    'amazon' | 'hibid' | 'liveauctioneers' | 'proxibid' | 'bidsquare' | 'bidwrangler' | 'generic';
  kind: 'product' | 'auction';
  url: string;
  listing_id: string | null;
  title: string | null;
  images: string[];
  price: Money | null;
  shop: string | null;
  condition: string | null;
  variant: string | null;
  category: string | null;
  auction: AuctionInfo | null;
  missing: string[];
  source: string;
};

export type ParseOptions = {
  /** Observation time; hosts inject it. */
  now?: Date;
  /** IANA zone for page times without a zone; default is the host zone. */
  timeZone?: string;
};

const TOP_FIELDS = [
  'listing_id',
  'title',
  'images',
  'price',
  'shop',
  'condition',
  'variant',
  'category',
] as const;
const AUCTION_FIELDS = [
  'kind',
  'house',
  'auction_title',
  'lot_number',
  'starts_at',
  'ends_at',
  'current_bid',
  'starting_bid',
  'bid_count',
  'estimate_low',
  'estimate_high',
  'buyers_premium_pct',
  'pickup_location',
  'status',
] as const;
const MONEY_FIELDS = new Set([
  'price',
  'current_bid',
  'starting_bid',
  'estimate_low',
  'estimate_high',
]);

function addMissing(out: string[], path: string, field: string, value: unknown): void {
  if (value === null || (Array.isArray(value) && value.length === 0)) out.push(path);
  else if (MONEY_FIELDS.has(field) && (value as Money).currency === null)
    out.push(`${path}.currency`);
}

/** The `missing` list for a result: every unknown value, in schema order. */
export function missingFields(r: Omit<ListingResult, 'missing'>): string[] {
  const out: string[] = [];
  for (const f of TOP_FIELDS) addMissing(out, f, f, r[f]);
  if (r.auction) for (const f of AUCTION_FIELDS) addMissing(out, `auction.${f}`, f, r.auction[f]);
  return out;
}

/** One lot of an auction catalog page (tools/fixtures/auction-catalog-schema.json, WP-6.2). */
export type CatalogLot = {
  site_lot_id: string;
  lot_number: string | null;
  url: string;
  title: string | null;
  description: string | null;
  image_urls: string[];
  category: string | null;
  estimate_low: Money | null;
  estimate_high: Money | null;
  current_bid: Money | null;
  bid_count: number | null;
  ends_at: string | null;
  tz_assumed: boolean;
  status: 'open' | 'closing' | 'closed' | null;
};

/** The auction of a catalog, read from page 1. */
export type CatalogAuction = {
  title: string | null;
  house: string | null;
  kind: 'timed' | 'live' | null;
  starts_at: string | null;
  ends_at: string | null;
  tz_assumed: boolean;
  pickup_text: string | null;
  pickup_location: string | null;
  lot_count: number | null;
  currency: string | null;
  buyers_premium_pct: number | null;
};

export type AuctionCatalogPage = {
  site: 'hibid';
  url: string;
  site_auction_id: string;
  page: number;
  page_size: number;
  total: number | null;
  has_more: boolean;
  auction: CatalogAuction | null;
  lots: CatalogLot[];
};
