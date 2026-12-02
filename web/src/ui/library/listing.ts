// The values a product or auction card shows, and how fresh they are (SHOP-04, "never present
// stale values as fresh"). The user's corrections (`user_overrides`) win over observed values.
// The web never reads listing sites (05-listing-refresh.md): these are the last values a Mac, an
// iPhone or Firefox saw. A product's price is as fresh as the time it was written (its own HLC
// version in `field_versions`) or seen on a visit, never as fresh as its details row: a cut-out
// or its polish bumps `updated_at` and says nothing about the price (phase-6 QA 3).
import type { Row } from '@saver/extension/sync/merge';
import { createdMs, timeOf } from '@/core/scope';

export interface ListingValues {
  kind: 'price' | 'bid' | 'estimate' | null;
  amount: number | null;
  currency: string | null;
  /** When these values were seen; null when nobody has seen them. */
  asOf: number | null;
  endsAt: number | null;
  status: string | null;
  checkError: string | null;
}

function num(v: unknown): number | null {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() ? Number(v) : NaN;
  return Number.isFinite(n) ? n : null;
}

/** The wall-clock time of a field's version (an HLC `ms:counter:device`), or null. */
function versionTime(row: Row, field: string): number | null {
  const v = (row.field_versions as Record<string, unknown> | undefined)?.[field];
  if (typeof v !== 'string') return null;
  const ms = Number(v.split(':')[0]);
  return Number.isFinite(ms) && ms > 0 ? ms : null;
}

/**
 * When a product's price was seen: its own version's time, or a later visit's that saw the same
 * price; a price only a visit saw, that visit's. Without a version, the item's capture time (the
 * price is never newer than when it was written). Null without a price.
 */
function priceTime(item: Row, product: Row): number | null {
  const price = num(product.price);
  const seen = num(product.seen_price);
  const seenAt = timeOf(product.seen_at) ?? versionTime(product, 'seen_price');
  if (price !== null) {
    const written = versionTime(product, 'price') ?? createdMs(item);
    return seen === price && seenAt !== null ? Math.max(written, seenAt) : written;
  }
  if (seen !== null) return seenAt ?? createdMs(item);
  return null;
}

export function listingValues(item: Row, product?: Row, auction?: Row): ListingValues | null {
  if (item.type === 'product' && product) {
    const amount = num(product.price) ?? num(product.seen_price);
    return {
      kind: amount === null ? null : 'price',
      amount,
      currency: (product.currency as string | null) ?? null,
      asOf: priceTime(item, product),
      endsAt: null,
      status: null,
      checkError: null,
    };
  }
  if (item.type === 'auction' && auction) {
    const o = (auction.user_overrides as Record<string, unknown> | null) ?? {};
    const pick = (field: string) => (field in o ? o[field] : auction[`observed_${field}`]);
    const bid = num(pick('current_bid'));
    const starting = num(pick('starting_bid'));
    const low = num(auction.estimate_low);
    const kind = bid !== null || starting !== null ? 'bid' : low !== null ? 'estimate' : null;
    return {
      kind,
      amount: bid ?? starting ?? low,
      currency: (auction.currency as string | null) ?? null,
      asOf: timeOf(auction.last_refreshed_at) ?? timeOf(auction.observed_at),
      endsAt: timeOf(pick('ends_at')),
      status: (pick('status') as string | null) ?? null,
      checkError: (auction.last_check_error as string | null) ?? null,
    };
  }
  return null;
}

/** Values older than this are shown as "may be out of date". */
export const STALE_AFTER_MS = 6 * 3600_000;
