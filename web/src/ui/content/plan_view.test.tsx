// @vitest-environment jsdom
// vitest:plan_view (WP-10.11 review findings): the max bid field of the priority list. Enter and
// leaving the field save the draft; Escape puts the saved value back and saves nothing.
import type { Row } from '@saver/extension/sync/merge';
import { cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AppContext, type AppState } from '@/ui/app/context';
import { MaxBid } from './ShoppingViews';

const setMaxBid = vi.fn(() => Promise.resolve());
vi.mock('./TierPicker', () => ({
  TIER_COLOR: {},
  TierPicker: () => null,
  usePlanEditor: () => ({ setMaxBid, setTier: vi.fn() }),
}));

afterEach(() => {
  cleanup();
  setMaxBid.mockClear();
});

const item = { id: 'lot-1', type: 'auction', title: 'Brass lamp' } as Row;
const entry = { id: 'entry-1', item_id: 'lot-1', max_bid: 40, currency: 'USD' } as Row;

function field() {
  const app = {
    library: { auctions: new Map() },
    notify: vi.fn(),
  } as unknown as AppState;
  const view = render(
    <AppContext.Provider value={app}>
      <MaxBid entry={entry} item={item} />
    </AppContext.Provider>,
  );
  return view.getByRole('textbox') as HTMLInputElement;
}

describe('max bid', () => {
  it('saves the draft on Enter', () => {
    const input = field();
    input.focus();
    fireEvent.change(input, { target: { value: '55' } });
    fireEvent.keyDown(input, { key: 'Enter' });
    expect(setMaxBid).toHaveBeenCalledWith('lot-1', 55, 'USD');
  });

  it('cancels on Escape: nothing is saved and the saved value comes back', () => {
    const input = field();
    input.focus();
    fireEvent.change(input, { target: { value: '99' } });
    fireEvent.keyDown(input, { key: 'Escape' });
    expect(setMaxBid).not.toHaveBeenCalled();
    expect(input.value).toBe('40');
    // The next edit saves as usual.
    input.focus();
    fireEvent.change(input, { target: { value: '60' } });
    fireEvent.blur(input);
    expect(setMaxBid).toHaveBeenCalledWith('lot-1', 60, 'USD');
  });
});
