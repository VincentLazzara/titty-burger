// @vitest-environment jsdom
// vitest:listing_panel (phase-7 QA #5): the overlay's Product section shows a price the way the
// catalog captions do: a whole price without ".00", cents only when they are not zero. Its price
// history follows the same format. A product with no price, no price seen and no time its values
// are as of (a generic page saved as a product) shows no panel at all (Direction A), rather than
// "No value yet · Never checked · Prices seen: none"; a lot always shows its panel.
import type { Row } from '@saver/extension/sync/merge';
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AppContext, type AppState } from '@/ui/app/context';
import { TipProvider } from '@/ui/kit/popover';
import { ListingPanel, listingShown } from './ListingPanel';

vi.mock('./TierPicker', () => ({
  usePlanEntry: () => null,
  TierPicker: () => <div data-tier-picker="" />,
}));

afterEach(cleanup);

const item = {
  id: 'item-1',
  type: 'product',
  title: 'Lounge Side Chair',
  created_at: new Date().toISOString(),
  deleted_at: null,
} as Row;

function panel(price: string, history: Row[] = []) {
  const product = {
    id: 'item-1',
    price,
    currency: 'USD',
    seen_at: new Date().toISOString(),
  } as Row;
  const app = {
    library: { products: new Map([['item-1', product]]), auctions: new Map() },
  } as unknown as AppState;
  return render(
    <AppContext.Provider value={app}>
      <ListingPanel item={item} rows={{ price_observations: history }} />
    </AppContext.Provider>,
  );
}

describe('the overlay’s Product section', () => {
  it('shows a whole price without cents, as the cards do', () => {
    const view = panel('115.00', [
      {
        id: 'o1',
        amount: '120.00',
        currency: 'USD',
        kind: 'visit',
        observed_at: '2026-11-01T00:00:00Z',
        deleted_at: null,
      } as Row,
    ]);
    expect(view.container.textContent).toContain('$115');
    expect(view.container.textContent).not.toContain('$115.00');
    expect(view.container.textContent).toContain('$120');
    expect(view.container.textContent).not.toContain('$120.00');
  });

  it('keeps the cents when they are not zero', () => {
    const view = panel('89.50');
    expect(view.container.textContent).toContain('$89.50');
  });
});

describe('a product without values', () => {
  function bare(product: Row | undefined, history: Row[] = []) {
    const app = {
      library: {
        products: new Map(product ? [['item-1', product]] : []),
        auctions: new Map(),
      },
    } as unknown as AppState;
    return render(
      <AppContext.Provider value={app}>
        <ListingPanel item={item} rows={{ price_observations: history }} />
      </AppContext.Provider>,
    );
  }

  it('shows no panel, rather than "No value yet" and "Never checked"', () => {
    for (const product of [undefined, { id: 'item-1', price: null, seen_price: null } as Row]) {
      const view = bare(product);
      expect(view.container.textContent).toBe('');
      cleanup();
    }
    expect(listingShown(item, { id: 'item-1' } as Row, undefined, [])).toBe(false);
  });

  it('shows it once a price was seen, or a past price is in its history', () => {
    const seen = { id: 'item-1', seen_price: '40', currency: 'USD' } as Row;
    expect(listingShown(item, seen, undefined, [])).toBe(true);
    const observed = {
      id: 'o1',
      amount: '50',
      currency: 'USD',
      kind: 'visit',
      observed_at: '2026-11-01T00:00:00Z',
      deleted_at: null,
    } as Row;
    expect(listingShown(item, { id: 'item-1' } as Row, undefined, [observed])).toBe(true);
    expect(
      listingShown(item, { id: 'item-1' } as Row, undefined, [{ ...observed, deleted_at: 'x' }]),
    ).toBe(false);
    const view = bare(seen);
    expect(view.container.textContent).toContain('$40');
  });

  it('always shows a lot’s', () => {
    expect(listingShown({ ...item, type: 'auction' } as Row, undefined, undefined, [])).toBe(true);
    expect(listingShown({ ...item, type: 'image' } as Row, undefined, undefined, [])).toBe(false);
  });
});

// Audit #47 (WP-10.26): an ended lot says "Final bid" and offers no tiers; an open one offers them.
describe('the overlay’s Auction section', () => {
  function auctionPanel(fields: Record<string, unknown>) {
    const lot = { ...item, id: 'lot-1', type: 'auction', title: 'Wool rug' } as Row;
    const auction = {
      id: 'lot-1',
      currency: 'USD',
      observed_current_bid: 40,
      observed_status: 'open',
      observed_at: new Date().toISOString(),
      user_overrides: null,
      ...fields,
    } as unknown as Row;
    const app = {
      library: { products: new Map(), auctions: new Map([['lot-1', auction]]) },
    } as unknown as AppState;
    return render(
      <AppContext.Provider value={app}>
        <TipProvider>
          <ListingPanel item={lot} rows={{ price_observations: [] }} />
        </TipProvider>
      </AppContext.Provider>,
    );
  }

  it('says Final bid and hides the tiers once the lot has ended', () => {
    const view = auctionPanel({
      observed_status: 'closed',
      observed_ends_at: new Date(Date.now() - 3600_000).toISOString(),
    });
    expect(view.container.textContent).toContain('final bid');
    expect(view.container.textContent).not.toContain('current bid');
    expect(view.container.querySelector('[data-tier-picker]')).toBeNull();
  });

  it('offers the tiers and a countdown while the lot is open', () => {
    const view = auctionPanel({
      observed_ends_at: new Date(Date.now() + 5 * 3600_000).toISOString(),
    });
    expect(view.container.textContent).toContain('current bid');
    expect(view.container.querySelector('[data-tier-picker]')).not.toBeNull();
    expect(view.container.querySelector('[data-countdown]')).not.toBeNull();
  });
});
