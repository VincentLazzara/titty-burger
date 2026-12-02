// @vitest-environment jsdom
// vitest:shopping_prices (phase-8 Q3): the auctions list says a lot's bid as its card and the
// overlay do, a whole price without cents; a price with cents keeps them. The overlay's research
// opinion (estimate, suggested max bid) says its amounts the same way.
import type { Row } from '@saver/extension/sync/merge';
import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AppContext, type AppState } from '@/ui/app/context';
import { UiContext, type UiState } from '@/ui/library/ui-state';
import { ResearchPanel } from './OpinionPanels';
import { LotRow } from './ShoppingViews';

vi.mock('./TierPicker', () => ({
  TIER_COLOR: {},
  TierPicker: () => null,
  usePlanEditor: () => ({ setMaxBid: vi.fn(), setTier: vi.fn() }),
}));

vi.mock('@/ui/library/media', () => ({ AssetImage: () => null, cardAsset: () => null }));

afterEach(cleanup);

function lot(bid: number) {
  const item = { id: 'lot-1', type: 'auction', title: 'Brass lamp' } as Row;
  const auction = {
    id: 'a-1',
    item_id: 'lot-1',
    observed_current_bid: bid,
    currency: 'USD',
    user_overrides: null,
  } as unknown as Row;
  const app = {
    library: { auctions: new Map([['lot-1', auction]]), products: new Map(), assets: new Map() },
  } as unknown as AppState;
  const ui = { openItem: vi.fn() } as unknown as UiState;
  return render(
    <AppContext.Provider value={app}>
      <UiContext.Provider value={ui}>
        <ul>
          <LotRow item={item} />
        </ul>
      </UiContext.Provider>
    </AppContext.Provider>,
  );
}

describe('a lot in the auctions list', () => {
  it('says a whole bid without cents', () => {
    const view = lot(120);
    expect(view.container.textContent).toContain('$120');
    expect(view.container.textContent).not.toContain('$120.00');
  });

  it('keeps the cents of a bid that has them', () => {
    expect(lot(89.5).container.textContent).toContain('$89.50');
  });
});

describe('a research opinion in the overlay', () => {
  function report(fields: Record<string, unknown>) {
    const r = {
      id: 'r-1',
      status: 'done',
      created_at: '2026-11-01T12:00:00Z',
      deleted_at: null,
      currency: 'USD',
      ...fields,
    } as unknown as Row;
    return render(<ResearchPanel reports={[r]} />).container.textContent ?? '';
  }

  it('says whole amounts without cents', () => {
    const text = report({ est_value_low: 200, est_value_high: 350, suggested_max_bid: 180 });
    expect(text).toContain('$200');
    expect(text).toContain('$350');
    expect(text).toContain('$180');
    expect(text).not.toContain('.00');
  });

  it('keeps the cents of an amount that has them', () => {
    expect(report({ suggested_max_bid: 179.5 })).toContain('$179.50');
  });
});
