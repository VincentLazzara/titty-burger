// @vitest-environment jsdom
// vitest:catalog_narrow (WP-10.19, phase-7 QA 4): on a phone-width catalog card (two columns of
// about 170 px) a long name wraps onto two lines instead of ending in an ellipsis, and the price
// stays whole beside its first line. Every catalog card of that width keeps room for two lines,
// so cards side by side are the same height whatever their names. Wider cards (the desktop
// grid) keep the name on one line.
import type { Row } from '@saver/extension/sync/merge';
import { cleanup, render, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppContext, type AppState } from '@/ui/app/context';
import { TipProvider } from '@/ui/kit/popover';
import { CATALOG, Card, cardHeight, catalogLayout } from './Card';
import { UiContext, type UiState } from './ui-state';

vi.mock('@/data/library', () => ({ useItemStatus: () => null, useItemRows: () => null }));

beforeEach(() => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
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

const product = (title: string) =>
  ({
    id: 'item-1',
    type: 'product',
    title,
    source_url: 'https://shop.example.com/p',
    source_domain: 'shop.example.com',
    cover_asset_id: null,
    favorite: false,
    archived: false,
    pin_key: null,
    deleted_at: null,
  }) as Row;

function renderCard(item: Row, width: number) {
  const app = {
    account: { write: vi.fn() },
    cache: { url: vi.fn(() => Promise.resolve('blob:x')) },
    library: {
      assets: new Map(),
      products: new Map([
        [item.id, { id: item.id, shop: 'Hay', category: 'Chairs', price: 1250, currency: 'USD' }],
      ]),
      auctions: new Map(),
      index: {
        collections: [],
        memberships: new Map(),
        reading: new Map(),
        transcripts: new Map(),
      },
    },
    organize: { setFavorite: vi.fn() },
    notify: vi.fn(),
    online: true,
    prefs: { collections: {} },
  } as unknown as AppState;
  const height = cardHeight(item, [], width);
  render(
    <AppContext.Provider value={app}>
      <UiContext.Provider value={{ openItem: vi.fn() } as unknown as UiState}>
        <TipProvider>
          <Card
            item={item}
            width={width}
            height={height}
            selected={false}
            onPointer={vi.fn()}
            onOpen={vi.fn()}
          />
        </TipProvider>
      </UiContext.Provider>
    </AppContext.Provider>,
  );
  const caption = document.querySelector<HTMLElement>('[data-catalog-caption]')!;
  return { height, caption, name: within(caption).getByText(String(item.title)) };
}

describe('a narrow catalog card', () => {
  it('keeps room for a two-line name below the narrow width, one line above it', () => {
    const narrow = catalogLayout(170);
    expect(narrow.nameLines).toBe(2);
    expect(narrow.height).toBe(CATALOG.inset + narrow.plate + CATALOG.caption + CATALOG.name);
    const wide = catalogLayout(260);
    expect(wide.nameLines).toBe(1);
    expect(wide.height).toBe(CATALOG.inset + wide.plate + CATALOG.caption);
    // A phone at 430 px still has two columns of about 190 px: two lines there too.
    expect(catalogLayout(190).nameLines).toBe(2);
    expect(catalogLayout(CATALOG.twoLinesBelow).nameLines).toBe(1);
  });

  it('is the same height whatever its name, so a row of cards lines up', () => {
    for (const width of [150, 170, 190, 240, 300]) {
      const short = cardHeight(product('Vase'), [], width);
      const long = cardHeight(product('Painted Porcelain Teapot with a Bamboo Handle'), [], width);
      expect(long).toBe(short);
      expect(long).toBe(catalogLayout(width).height);
    }
  });

  it('wraps a long name onto two lines and keeps the price whole beside its first line', () => {
    const { caption, name } = renderCard(product('Painted Porcelain Teapot'), 170);
    expect(name.className).toMatch(/line-clamp-2/);
    expect(name.className).not.toMatch(/\btruncate\b/);
    expect(name.getAttribute('title')).toBe('Painted Porcelain Teapot');
    const line = name.parentElement!;
    expect(line.style.height).toBe(`${2 * CATALOG.name}px`);
    // The price sits at the top of the two lines and never shrinks.
    expect(line.className).toMatch(/items-start/);
    const price = caption.querySelector<HTMLElement>('[data-price]')!;
    expect(price.textContent).toBe('$1,250');
    expect(price.className).toMatch(/shrink-0/);
    expect(price.parentElement).toBe(line);
  });

  it('keeps the name on one line at desktop width', () => {
    const { name } = renderCard(product('Painted Porcelain Teapot'), 260);
    expect(name.className).toMatch(/\btruncate\b/);
    expect(name.className).not.toMatch(/line-clamp-2/);
    expect(name.parentElement!.style.height).toBe(`${CATALOG.name}px`);
  });
});
