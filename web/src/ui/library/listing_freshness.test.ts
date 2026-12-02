// vitest:listing_freshness (phase-6 QA 3 and 8): a product's price is as fresh as the time it was
// written or seen, never as fresh as its details row. A cut-out or its polish (padding, shadow,
// Re-run, the server marking it ready) bumps `product_details.updated_at`; the price stays as old
// as its own version (`field_versions.price`, an HLC `ms:counter:device`), so its stale dot stays.
// A visit that saw the same price later confirms it. Without a version, the item's capture time.
// Catalog captions show a whole price without ".00".
import type { Row } from '@saver/extension/sync/merge';
import { describe, expect, it } from 'vitest';
import { formatPrice } from './format';
import { listingValues, STALE_AFTER_MS } from './listing';

const DAY = 86_400_000;
const at = (ms: number) => new Date(ms).toISOString();
const hlc = (ms: number, device = 'dev-a') => `${String(ms).padStart(15, '0')}:00000:${device}`;

const NOW = Date.parse('2026-11-07T12:00:00Z');
const item = (fields: Partial<Row> = {}): Row =>
  ({
    id: 'item-1',
    type: 'product',
    title: 'Linen curtain',
    created_at: at(NOW - 30 * DAY),
    ...fields,
  }) as Row;

describe('a product price’s freshness', () => {
  it('comes from the price’s own version, not from the details row’s edit time', () => {
    const product = {
      id: 'item-1',
      price: '89.00',
      currency: 'USD',
      updated_at: at(NOW - 60_000), // a polish change a minute ago
      field_versions: {
        price: hlc(NOW - 3 * DAY),
        'polish_params.padding_pct': hlc(NOW - 60_000),
        polish_state: hlc(NOW - 60_000),
      },
    } as Row;
    const v = listingValues(item(), product);
    expect(v?.asOf).toBe(NOW - 3 * DAY);
    expect(NOW - v!.asOf! > STALE_AFTER_MS).toBe(true);
  });

  it('falls back to the capture time, never to updated_at, when the price has no version', () => {
    const product = {
      id: 'item-1',
      price: 40,
      currency: 'USD',
      updated_at: at(NOW - 1000),
      field_versions: {},
    } as Row;
    expect(listingValues(item(), product)?.asOf).toBe(NOW - 30 * DAY);
  });

  it('is the visit’s time when a later visit saw the same price', () => {
    const product = {
      id: 'item-1',
      price: 40,
      seen_price: 40,
      seen_at: at(NOW - 2 * 3600_000),
      field_versions: { price: hlc(NOW - 10 * DAY) },
    } as Row;
    expect(listingValues(item(), product)?.asOf).toBe(NOW - 2 * 3600_000);
  });

  it('keeps the price’s own time when a visit saw a different price', () => {
    const product = {
      id: 'item-1',
      price: 40,
      seen_price: 35,
      seen_at: at(NOW - 2 * 3600_000),
      field_versions: { price: hlc(NOW - 10 * DAY) },
    } as Row;
    expect(listingValues(item(), product)).toMatchObject({ amount: 40, asOf: NOW - 10 * DAY });
  });

  it('uses the visit’s time for a price only a visit saw', () => {
    const product = {
      id: 'item-1',
      seen_price: 35,
      seen_at: at(NOW - 2 * 3600_000),
      updated_at: at(NOW),
    } as Row;
    expect(listingValues(item(), product)).toMatchObject({
      amount: 35,
      asOf: NOW - 2 * 3600_000,
    });
  });

  it('has no time without a price', () => {
    const product = { id: 'item-1', updated_at: at(NOW) } as Row;
    expect(listingValues(item(), product)?.asOf).toBeNull();
  });
});

describe('catalog prices', () => {
  it('drop ".00" from a whole price, and keep cents otherwise', () => {
    expect(formatPrice(299, 'USD', { whole: true })).toBe('$299');
    expect(formatPrice('89.00', 'USD', { whole: true })).toBe('$89');
    expect(formatPrice(89.5, 'USD', { whole: true })).toBe('$89.50');
    expect(formatPrice(1250, 'USD', { whole: true })).toBe('$1,250');
    // Without `whole` (bid histories, max bids, opinion panels) a price keeps its cents. The
    // overlay's Product section uses `whole` too (phase-7 QA #5, vitest:listing_panel).
    expect(formatPrice(299, 'USD')).toBe('$299.00');
  });
});
