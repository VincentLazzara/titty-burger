// @vitest-environment jsdom
// Collection page tiles and the card faces (WP-10.22; R-20, R-47, audit #13, #30): a page that
// sets a face for a kind draws its tiles with that face, and its caption style on its pictures;
// a kind the face does not fit keeps the Home face; tiles show the note's first words as the
// library does; a text tile's label is a paper footer, never a photo scrim; the select circle has
// a tooltip, not a `title`.
import type { Row } from '@saver/extension/sync/merge';
import { cleanup, render } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_STYLE, type PageStyle } from '@/core/page/style';
import { AppContext, type AppState } from '@/ui/app/context';
import { TipProvider } from '@/ui/kit/popover';
import { UiContext, type UiState } from '@/ui/library/ui-state';
import { PageContext, type PageContextValue } from '../context';
import { Tile, type TileProps } from './Tile';

vi.mock('@/data/library', () => ({ useItemStatus: () => null, useItemRows: () => null }));
vi.mock('@/data/cutouts', () => ({ useCutoutRunning: () => false, setCutoutRunning: () => {} }));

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

const row = (fields: Partial<Row>): Row =>
  ({
    id: 'x',
    type: 'image',
    title: null,
    body_md: null,
    pin_key: null,
    favorite: false,
    deleted_at: null,
    created_at: '2026-11-03T09:00:00Z',
    ...fields,
  }) as Row;

function drawTile(
  item: Row,
  props: Partial<TileProps> = {},
  style: Partial<PageStyle> | null = null,
): HTMLElement {
  const app = {
    cache: { url: () => new Promise(() => {}) },
    library: {
      assets: new Map(),
      products: new Map(),
      auctions: new Map(),
      index: { collections: [], memberships: new Map() },
    },
    organize: {},
    notify: vi.fn(),
    prefs: { collections: {} },
  } as unknown as AppState;
  const page = style ? ({ style: { ...DEFAULT_STYLE, ...style } } as PageContextValue) : null;
  const node: ReactNode = (
    <Tile
      item={item}
      width={240}
      height={260}
      media={260}
      variant="tile"
      captions={false}
      selected={false}
      onPointer={() => {}}
      onOpen={() => {}}
      {...props}
    />
  );
  const { container } = render(
    <AppContext.Provider value={app}>
      <UiContext.Provider value={{ openItem: vi.fn() } as unknown as UiState}>
        <TipProvider>
          <PageContext.Provider value={page}>{node}</PageContext.Provider>
        </TipProvider>
      </UiContext.Provider>
    </AppContext.Provider>,
  );
  return container.querySelector<HTMLElement>(`[data-item="${item.id}"]`)!;
}

describe('collection page tiles wear the page’s faces', () => {
  it('draws a note tile as a sticky note when the page chose sticky notes', () => {
    const note = row({ id: 'n', type: 'note', title: 'Packing', body_md: 'Passport\nCharger' });
    const tile = drawTile(note, {}, { cardFaces: { note: 'sticky' } });
    expect(tile.dataset.face).toBe('sticky');
    expect(tile.querySelector('[data-sticky]')).not.toBeNull();
    expect(tile.textContent).toContain('Passport');
  });

  it('keeps today’s tile when the page chose nothing', () => {
    const note = row({ id: 'n', type: 'note', body_md: 'Milk' });
    expect(drawTile(note, {}, { cardFaces: {} }).dataset.face).toBeUndefined();
  });

  it('puts the page’s caption style on its pictures', () => {
    const photo = row({ id: 'p', type: 'image', title: 'Monstera' });
    const tile = drawTile(photo, {}, { captionStyle: 'glass' });
    expect(tile.querySelector('[data-caption="glass"]')!.textContent).toContain('Monstera');
  });

  it('fits a chosen face into the tile’s box', () => {
    const note = row({ id: 'n', type: 'note', body_md: 'word '.repeat(200) });
    const tile = drawTile(note, { height: 180, media: 180 }, { cardFaces: { note: 'journal' } });
    expect(tile.style.height).toBe('180px');
    expect(tile.querySelector<HTMLElement>('.card-frame')!.style.height).toBe('180px');
  });
});

describe('tiles show the note’s first words', () => {
  it('on a picture, a link, a product and a file; never on a note', () => {
    for (const [type, extra] of [
      ['image', {}],
      ['bookmark', { source_url: 'https://a.com/x', title: 'A page' }],
      ['product', { title: 'Lamp' }],
      ['file', { title: 'Lease.pdf' }],
    ] as const) {
      const tile = drawTile(row({ id: type, type, body_md: 'Wow very nice.', ...extra }));
      const snip = tile.querySelector('[data-note-snippet]');
      expect(snip?.textContent, type).toBe('Wow very nice.');
      cleanup();
    }
    const note = drawTile(row({ id: 'n', type: 'note', body_md: 'Wow very nice.' }));
    expect(note.querySelector('[data-note-snippet]')).toBeNull();
  });

  it('not on a tile too small for words', () => {
    const tile = drawTile(row({ id: 's', type: 'image', body_md: 'Wow' }), {
      width: 90,
      height: 90,
      media: 90,
    });
    expect(tile.querySelector('[data-note-snippet]')).toBeNull();
  });
});

describe('a text tile’s label (audit #30)', () => {
  it('is a paper footer on a bento, never a photo scrim, for notes and quotes alike', () => {
    for (const item of [
      row({ id: 'n', type: 'note', title: 'Packing list', body_md: 'Passport' }),
      row({ id: 'q', type: 'text', body_md: 'Less, but better.', source_title: 'Rams' }),
    ]) {
      const tile = drawTile(item, { variant: 'bento', captions: true });
      const label = tile.querySelector<HTMLElement>('[data-overlay-caption]')!;
      expect(label, item.type as string).not.toBeNull();
      expect(label.className).not.toMatch(/from-black/);
      expect(label.dataset.overlayCaption).toBe('paper');
      cleanup();
    }
  });
});

describe('tile controls', () => {
  it('give the select circle a tooltip, not a title', () => {
    const tile = drawTile(row({ id: 'p', type: 'image' }));
    const select = tile.querySelector('button[aria-label="Select"]')!;
    expect(select.hasAttribute('title')).toBe(false);
    expect(select.hasAttribute('data-select-circle')).toBe(true);
  });
});
