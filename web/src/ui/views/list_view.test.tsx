// @vitest-environment jsdom
// vitest:list_view (phase-6 QA 7): a product's line in the library's list view says what it is,
// as its card does: Brand · Category and its price (whole, with a dot when it may be out of date),
// not the shop's domain. Other items keep their site and tags.
import type { Row } from '@saver/extension/sync/merge';
import { cleanup, render, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppContext, type AppState } from '@/ui/app/context';
import { TipProvider } from '@/ui/kit/popover';
import { UiContext, type UiState } from '@/ui/library/ui-state';
import { ListRow } from './ListView';

vi.mock('@/ui/library/drag', () => ({ useCardDragProps: () => ({}) }));
vi.mock('@/data/library', () => ({ useItemStatus: () => null }));

beforeEach(() => {
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      observe() {}
      disconnect() {}
    },
  );
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const hlc = (ms: number) => `${String(ms).padStart(15, '0')}:00000:dev`;

function show(item: Row, product?: Row, tags: string[] = []) {
  const app = {
    account: {},
    cache: { url: () => new Promise(() => {}) },
    library: {
      assets: new Map(),
      products: new Map(product ? [[item.id, product]] : []),
      auctions: new Map(),
      index: { collections: [], memberships: new Map() },
    },
    organize: {},
    notify: vi.fn(),
    online: true,
    prefs: { collections: {} },
  } as unknown as AppState;
  return render(
    <AppContext.Provider value={app}>
      <UiContext.Provider value={{ openItem: vi.fn() } as unknown as UiState}>
        <TipProvider>
          <ListRow
            item={item}
            assets={undefined}
            product={product}
            tags={tags}
            selected={false}
            style={{}}
            onPointer={vi.fn()}
            onOpen={vi.fn()}
            onActivate={vi.fn()}
          />
        </TipProvider>
      </UiContext.Provider>
    </AppContext.Provider>,
  );
}

const base = {
  id: 'item-1',
  title: 'Air Force 1',
  source_url: 'https://shop.example.com/af1',
  source_domain: 'shop.example.com',
  created_at: '2026-11-01T00:00:00Z',
  deleted_at: null,
  pin_key: null,
  favorite: false,
};

describe('a list view line', () => {
  it('says Brand · Category and the price for a product', () => {
    const { container } = show(
      { ...base, type: 'product' } as Row,
      {
        id: 'item-1',
        shop: 'Nike',
        category: 'Sneakers',
        price: '115.00',
        currency: 'USD',
        field_versions: { price: hlc(Date.now() - 10 * 86_400_000) },
      } as Row,
    );
    const line = container.querySelector<HTMLElement>('[data-item="item-1"]')!;
    expect(within(line).getByText('Nike · Sneakers')).toBeTruthy();
    expect(line.textContent).not.toContain('shop.example.com');
    const price = line.querySelector<HTMLElement>('[data-price]')!;
    expect(price.textContent).toBe('$115');
    expect(price.dataset.price).toBe('stale');
  });

  it('keeps the site and tags for other items', () => {
    const { container } = show({ ...base, type: 'bookmark' } as Row, undefined, ['shoes']);
    const line = container.querySelector<HTMLElement>('[data-item="item-1"]')!;
    expect(line.textContent).toContain('shop.example.com');
    expect(line.textContent).toContain('#shoes');
    expect(line.querySelector('[data-price]')).toBeNull();
  });
});
