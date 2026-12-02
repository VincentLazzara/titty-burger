// @vitest-environment jsdom
// vitest:catalog_tiles (WP-10.19, phase-6 QA 1, 7 and 8): a product or auction lot on a collection
// page looks as it does in the library, in every row layout: its catalog face (the newest cut-out,
// else the original, contained on the catalog plate, never cropped), with its price as the
// library card shows it (whole prices without ".00", a dot when it may be out of date). A row with
// captions puts Brand · Category, then the name and price, inside the card; the list layout says
// Brand · Category and the price on the line. A listing's box is square, as its plate is.
import type { Row } from '@saver/extension/sync/merge';
import { act, cleanup, render, within } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { useMemo, useRef } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { UndoStack, type PageEditor } from '@/core/page/editor';
import { placeId } from '@/core/page/ids';
import { ROW_LAYOUTS, type RowLayout } from '@/core/page/layouts';
import { LibraryIndex } from '@/core/scope';
import { DEFAULT_PREFS } from '@/prefs/prefs';
import { AppContext, type AppState, useApp } from '@/ui/app/context';
import { TipProvider } from '@/ui/kit/popover';
import { CATALOG } from '@/ui/library/Card';
import { UiContext, type UiState } from '@/ui/library/ui-state';
import { CollectionPage } from '../CollectionPage';
import { useCollectionPage } from '../controller';
import { fieldGeometry } from './geometry';
import { CATALOG_TILE_CAPTION, PAPER_PAD, SELECT_CORNER } from './Tile';

vi.mock('@/data/library', async () => ({
  useItemStatus: () => null,
  usePageRows: (await import('@/test/page_rows')).usePageRowsFromApp,
}));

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
      constructor(private cb: (e: { isIntersecting: boolean }[]) => void) {}
      observe() {
        this.cb([{ isIntersecting: true }]);
      }
      unobserve() {}
      disconnect() {}
    },
  );
  if (!globalThis.CSS?.escape) vi.stubGlobal('CSS', { escape: (s: string) => s });
  Element.prototype.scrollIntoView ??= () => {};
  Element.prototype.hasPointerCapture ??= () => false;
  Element.prototype.releasePointerCapture ??= () => {};
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const C = '01920000-0000-7000-8000-0000000000c1';
const CAL = { timeZone: 'UTC', firstWeekday: 1 };
const NOW = Date.now();
const hlc = (ms: number) => `${String(ms).padStart(15, '0')}:00000:dev`;

const asset = (itemId: string, role: string, sha: string, fields: Partial<Row> = {}): Row =>
  ({
    id: `${itemId}-${role}`,
    item_id: itemId,
    role,
    state: 'uploaded',
    deleted_at: null,
    mime: 'image/png',
    sha256: sha.padEnd(64, '0'),
    bucket: role === 'original' ? 'originals' : 'derived',
    storage_path: `u/${itemId}/${role}`,
    width: 1200,
    height: 600,
    created_at: '2026-11-07T00:00:00Z',
    ...fields,
  }) as Row;

const product = (id: string, title: string, day: number): Row =>
  ({
    id,
    type: 'product',
    title,
    source_url: 'https://shop.example.com/p',
    source_domain: 'shop.example.com',
    cover_asset_id: `${id}-original`,
    created_at: new Date(Date.UTC(2026, 9, day)).toISOString(),
    deleted_at: null,
    purged_at: null,
    favorite: false,
    archived: false,
    pin_key: null,
  }) as Row;

const ITEMS = [product('p1', 'Linen curtain', 1), product('p2', 'Air Force 1', 2)];
const ASSETS = new Map<string, Row[]>([
  ['p1', [asset('p1', 'original', 'orig1'), asset('p1', 'polished', 'cut1')]],
  ['p2', [asset('p2', 'original', 'orig2'), asset('p2', 'polished', 'cut2')]],
]);
const PRODUCTS = new Map<string, Row>([
  [
    'p1',
    {
      id: 'p1',
      shop: 'Example Linens',
      category: 'Curtains',
      price: '89.00',
      currency: 'USD',
      polish_state: 'ready',
      // A cut-out just finished: the row changed now, the price three days ago.
      updated_at: new Date(NOW).toISOString(),
      field_versions: { price: hlc(NOW - 3 * 86_400_000), polish_state: hlc(NOW) },
    } as Row,
  ],
  [
    'p2',
    {
      id: 'p2',
      shop: 'Nike',
      category: 'Sneakers',
      price: 115.5,
      currency: 'USD',
      polish_state: 'ready',
      field_versions: { price: hlc(NOW - 60_000) },
    } as Row,
  ],
]);

function Harness() {
  const { library, calendar } = useApp();
  const members = useMemo(
    () => library.index.query({ kind: 'collection', id: C }, {}, Date.now(), calendar),
    [library.index, calendar],
  );
  const editor = useMemo(
    () =>
      ({
        history: new UndoStack(),
        updateBlock: vi.fn(() => Promise.resolve()),
      }) as unknown as PageEditor,
    [],
  );
  const ctl = useCollectionPage(C, members, { editor });
  const nav = useRef(null);
  return (
    <CollectionPage
      controller={ctl!}
      selection={new Set()}
      selectedIds={[]}
      onPointer={() => {}}
      onOpen={() => {}}
      scroller={{ current: null }}
      nav={nav}
      keys
    />
  );
}

function setup(
  layout: RowLayout,
  captions: boolean,
  items: Row[] = ITEMS,
  assets: Map<string, Row[]> = ASSETS,
) {
  const index = new LibraryIndex({
    items,
    collections: [{ id: C, name: 'Desk', parent_id: null, sort_key: 'a', deleted_at: null }],
    item_collections: items.map((i) => ({
      id: `m-${i.id}`,
      item_id: i.id,
      collection_id: C,
      deleted_at: null,
    })),
    item_tags: [],
    reading_content: [],
  });
  const blocks = [
    {
      id: 'r1',
      collection_id: C,
      kind: 'row',
      parent_id: null,
      sort_key: 'a',
      block_props: { title: 'r1', layout, captions },
      deleted_at: null,
    },
  ] as Row[];
  const places = items.map((i, n) => ({
    id: placeId(C, i.id),
    collection_id: C,
    item_id: i.id,
    block_id: 'r1',
    sort_key: String.fromCharCode(97 + n),
    deleted_at: null,
  })) as Row[];
  const app = {
    account: {},
    library: {
      ready: true,
      index,
      assets,
      products: PRODUCTS,
      auctions: new Map(),
      devices: new Map(),
      rules: [],
      pageBlocks: new Map([[C, blocks]]),
      places: new Map([[C, places]]),
    },
    prefs: DEFAULT_PREFS,
    setPrefs: vi.fn(),
    calendar: CAL,
    organize: { renameCollection: vi.fn(() => Promise.resolve()) },
    notify: vi.fn(),
    cache: { url: (a: { sha256: string }) => Promise.resolve(`blob:${a.sha256}`) },
  } as unknown as AppState;
  const ui = { openItem: vi.fn(), confirm: vi.fn(() => Promise.resolve(true)) };
  return render(
    <AppContext.Provider value={app}>
      <UiContext.Provider value={ui as unknown as UiState}>
        <TipProvider>
          <Harness />
        </TipProvider>
      </UiContext.Provider>
    </AppContext.Provider>,
  );
}

const flush = () => act(() => Promise.resolve());
const cellOf = (root: ParentNode, id: string) =>
  root.querySelector<HTMLElement>(`[data-container="r1"] [data-cell="${id}"]`);

describe('a product on a collection page', () => {
  // A link list is one line of words, no plate (2026-11-13).
  it.each(ROW_LAYOUTS.filter((l) => l !== 'links').map((l) => [l]))(
    'shows its cut-out contained on the catalog plate in a %s row, with its price',
    async (layout) => {
      const { container } = setup(layout, false);
      await flush();
      const cell = cellOf(container, 'p1')!;
      expect(cell).not.toBeNull();
      const face = cell.querySelector<HTMLElement>('.catalog-plate [data-cutout]');
      expect(face?.dataset.cutout).toBe('polished');
      const img = face!.querySelector('img')!;
      expect(img.getAttribute('src')).toBe(`blob:${'cut1'.padEnd(64, '0')}`);
      expect(img.className).toMatch(/object-contain/);
      expect(img.className).not.toMatch(/object-cover/);
      expect(img.className).not.toMatch(/card-img/); // no zoom that would crop it
      // The price as the library card shows it: whole, with a dot when it may be out of date.
      const price = cell.querySelector<HTMLElement>('[data-price]')!;
      expect(price.textContent).toBe('$89');
      expect(price.dataset.price).toBe('stale');
      expect(price.querySelector('.bg-danger')).not.toBeNull();
    },
  );

  it.each(['row', 'rows2', 'grid', 'film', 'masonry', 'bento'] as RowLayout[])(
    'puts Brand · Category, the name and the price in the card of a %s row with captions',
    async (layout) => {
      const { container } = setup(layout, true);
      await flush();
      const cell = cellOf(container, 'p2')!;
      const caption = cell.querySelector<HTMLElement>('[data-catalog-caption]')!;
      expect(caption).not.toBeNull();
      expect(within(caption).getByText('Air Force 1')).toBeTruthy();
      expect(caption.querySelector('[data-price]')?.textContent).toBe('$115.50');
      expect(caption.querySelector('[data-price]')?.getAttribute('data-price')).toBe('fresh');
      if (layout !== 'bento') expect(within(caption).getByText('Nike · Sneakers')).toBeTruthy();
      // One price per card: not also a chip on the picture.
      expect(cell.querySelectorAll('[data-price]').length).toBe(1);
    },
  );

  it('says Brand · Category and the price on a list line, not the shop’s domain', async () => {
    const { container } = setup('list', false);
    await flush();
    const cell = cellOf(container, 'p1')!;
    expect(within(cell).getByText('Example Linens · Curtains')).toBeTruthy();
    expect(cell.textContent).not.toContain('shop.example.com');
    expect(cell.querySelector('[data-price]')?.textContent).toBe('$89');
  });

  it('gets a square box whatever its photo’s shape, as its plate is', () => {
    // A row the products overflow (it scrolls): square plates, not their 2:1 photos.
    const g = fieldGeometry(
      ITEMS,
      { layout: 'row', size: 2, aspect: 'natural', captions: false },
      300,
      ASSETS,
    );
    for (const box of g.boxes) expect(box.w).toBe(box.mh);
    // A short row of only products fills its width (round 2): the plates widen alike, the
    // picture contained on them, up to 2:1, whatever their photos' shapes.
    const short = fieldGeometry(
      ITEMS,
      { layout: 'row', size: 2, aspect: 'natural', captions: false },
      900,
      ASSETS,
    );
    expect(new Set(short.boxes.map((b) => b.mh)).size).toBe(1);
    expect(Math.abs(short.boxes[0].w - short.boxes[1].w)).toBeLessThanOrEqual(1);
    for (const box of short.boxes) expect(box.w / box.mh).toBeLessThanOrEqual(2);
    expect(Math.max(...short.boxes.map((b) => b.x + b.w))).toBe(900);
  });
});

describe('a row that mixes products with other items (phase-7, integrator issue)', () => {
  const photo = {
    id: 'i1',
    type: 'image',
    title: 'Oak shelf',
    source_url: 'https://pics.example.org/oak',
    source_domain: 'pics.example.org',
    cover_asset_id: 'i1-original',
    created_at: new Date(Date.UTC(2026, 9, 3)).toISOString(),
    deleted_at: null,
    purged_at: null,
    favorite: false,
    archived: false,
    pin_key: null,
  } as Row;
  const items = [...ITEMS, photo];
  const assets = new Map(ASSETS).set('i1', [asset('i1', 'original', 'origi1')]);

  it.each(['row', 'rows2', 'grid', 'film'] as RowLayout[])(
    'gives every card of a %s row with captions the same bottom and the same caption',
    async (layout) => {
      const { container } = setup(layout, true, items, assets);
      await flush();
      const product = cellOf(container, 'p1')!;
      const other = cellOf(container, 'i1')!;
      const productFrame = product.querySelector<HTMLElement>('.card-frame')!;
      const otherFrame = other.querySelector<HTMLElement>('.card-frame')!;
      // Both cards run to the foot of the box: their bottoms line up.
      expect(otherFrame.style.height).toBe(productFrame.style.height);
      expect(otherFrame.className).toMatch(/catalog-frame/);
      // The picture sits inset in the card as a product's plate does.
      const plate = product.querySelector<HTMLElement>('.catalog-plate')!;
      const picture = other.querySelector<HTMLElement>('[data-tile-picture]')!;
      expect(picture.style.margin).toBe(plate.style.margin);
      expect(picture.style.height).toBe(plate.style.height);
      // Its caption is inside the card and set as a product's: where it came from, then its name.
      const caption = otherFrame.querySelector<HTMLElement>('[data-catalog-caption]')!;
      expect(caption).not.toBeNull();
      expect(within(caption).getByText('pics.example.org')).toBeTruthy();
      const name = within(caption).getByText('Oak shelf');
      expect(name.className).toMatch(/text-\[14px\]/);
      expect(caption.querySelector('[data-price]')).toBeNull();
      // No second, centered caption under the card.
      expect(other.querySelector('.text-center')).toBeNull();
    },
  );

  it('holds the picture still in its inset: no lift, no zoom (phase-7; round 3, V1c)', async () => {
    const { container } = setup('row', true, items, assets);
    await flush();
    const picture = cellOf(container, 'i1')!.querySelector<HTMLElement>('[data-tile-picture]')!;
    // A translate would leave a strip of the card's surface at the foot of the picture, which has
    // no plate behind it; a zoom under the bar in its rounded clip was the tears' recipe.
    expect(picture.querySelector('.catalog-lift')).toBeNull();
    expect(picture.querySelector('.tile-lift')).toBeNull();
    const css = readFileSync(join(import.meta.dirname, '../../../styles.css'), 'utf8');
    expect(css).not.toMatch(/\.tile-lift[^{]*\{[^}]*scale/);
  });

  it('never shows the card around the picture (phase-8 Q1)', () => {
    const css = readFileSync(join(import.meta.dirname, '../../../styles.css'), 'utf8');
    // The picture has a ground of its own, so nothing of the card shows through at its edges.
    expect(css).toMatch(/\.tile-picture \{[^}]*background:/);
  });

  it('says a note’s words and a link’s site once, not on the picture and again below', async () => {
    const note = {
      ...photo,
      id: 'n1',
      type: 'note',
      title: null,
      body_md: 'Measure the alcove before ordering',
      source_url: null,
      source_domain: null,
      cover_asset_id: null,
    } as Row;
    const link = {
      ...photo,
      id: 'l1',
      type: 'bookmark',
      title: 'Shelving ideas',
      source_url: 'https://www.houseandhome.example/shelves',
      source_domain: 'houseandhome.example',
      cover_asset_id: null,
    } as Row;
    const { container } = setup('row', true, [...ITEMS, note, link], ASSETS);
    await flush();
    const noteCell = cellOf(container, 'n1')!;
    const words = noteCell.textContent!.split('Measure the alcove before ordering').length - 1;
    expect(words).toBe(1);
    const linkCell = cellOf(container, 'l1')!;
    expect(linkCell.textContent!.split('houseandhome.example').length - 1).toBe(1);
    expect(within(linkCell).getByText('Shelving ideas')).toBeTruthy();
  });

  it('says a word once when the item has no name of its own (phase-8 Q2)', async () => {
    // A note with a title and no words yet: the picture shows the title, the caption its date.
    const titled = {
      ...photo,
      id: 'n2',
      type: 'note',
      title: 'Ring the joiner about the alcove',
      body_md: null,
      source_url: null,
      source_domain: null,
      cover_asset_id: null,
    } as Row;
    // A link without a title: the site once (above the name), not also as the name.
    const bare = {
      ...photo,
      id: 'l2',
      type: 'bookmark',
      title: null,
      source_title: null,
      source_url: 'https://www.pinboard.example/u/x',
      source_domain: 'pinboard.example',
      cover_asset_id: null,
    } as Row;
    // A picture with no name and no site: "Image" once.
    const plain = {
      ...photo,
      id: 'i2',
      title: null,
      source_title: null,
      source_url: null,
      source_domain: null,
    } as Row;
    const assets = new Map(ASSETS).set('i2', [asset('i2', 'original', 'origi2')]);
    const { container } = setup('row', true, [...ITEMS, titled, bare, plain], assets);
    await flush();
    const count = (id: string, words: string) =>
      cellOf(container, id)!.textContent!.split(words).length - 1;
    expect(count('n2', 'Ring the joiner about the alcove')).toBe(1);
    expect(count('l2', 'pinboard.example')).toBe(1);
    expect(count('i2', 'Image')).toBe(1);
    // Each still has a name line, so the row's captions line up: its date.
    const date = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium' }).format(
      Date.UTC(2026, 9, 3),
    );
    for (const id of ['n2', 'l2', 'i2']) {
      const caption = cellOf(container, id)!.querySelector<HTMLElement>('[data-catalog-caption]')!;
      expect(caption.lastElementChild!.textContent).toBe(date);
    }
  });

  it('keeps a plain caption under the tiles of a row without products', async () => {
    // Two photos: a row of one is a feature card, its words beside it (review 2026-11-29).
    const desk = { ...photo, id: 'i2', title: 'Walnut desk', cover_asset_id: 'i2-original' };
    const { container } = setup(
      'row',
      true,
      [photo, desk],
      new Map([
        ['i1', assets.get('i1')!],
        ['i2', [asset('i2', 'original', 'origi2')]],
      ]),
    );
    await flush();
    const other = cellOf(container, 'i1')!;
    expect(other.querySelector('[data-catalog-caption]')).toBeNull();
    // Left aligned under the tile, as every card's words are (WP-10.22, audit #8).
    expect(other.querySelector('[data-tile-caption]')?.textContent).toBe('Oak shelf');
  });

  it('puts a lone photo’s name beside it, never a catalog caption', async () => {
    const { container } = setup('row', true, [photo], new Map([['i1', assets.get('i1')!]]));
    await flush();
    const cell = cellOf(container, 'i1')!;
    expect(cell.querySelector('[data-catalog-caption]')).toBeNull();
    expect(cell.querySelector('[data-feature] .page-feature-title')?.textContent).toBe('Oak shelf');
  });
});

describe('a row with products at phone width (phase-8 Q4)', () => {
  const LONG = 'Painted Porcelain Teapot with a Bamboo Handle';
  const items = [product('p1', LONG, 1), ITEMS[1]];
  const look = (layout: RowLayout, size = 2) => ({
    layout,
    size,
    aspect: 'natural' as const,
    captions: true,
  });

  it('keeps room for a two-line name under tiles narrower than a catalog card’s two-line width', () => {
    for (const layout of ['row', 'rows2', 'grid', 'film', 'masonry'] as RowLayout[]) {
      const narrow = fieldGeometry(items, look(layout), 360, ASSETS);
      const two = narrow.boxes.some((b) => b.w < CATALOG.twoLinesBelow);
      for (const b of narrow.boxes)
        expect(b.h - b.mh).toBe(CATALOG_TILE_CAPTION + (two ? CATALOG.name : 0));
    }
    // The phone's grid: two columns of about 170 px, so two lines.
    const grid = fieldGeometry(items, look('grid'), 360, ASSETS);
    expect(grid.boxes[0].w).toBeLessThan(CATALOG.twoLinesBelow);
    expect(grid.boxes[0].h - grid.boxes[0].mh).toBe(CATALOG_TILE_CAPTION + CATALOG.name);
    // Wide tiles on a desktop page keep one line, so their geometry is as before.
    const wide = fieldGeometry(items, look('grid', 4), 1100, ASSETS);
    expect(wide.boxes[0].w).toBeGreaterThanOrEqual(CATALOG.twoLinesBelow);
    for (const b of wide.boxes) expect(b.h - b.mh).toBe(CATALOG_TILE_CAPTION);
  });

  it('keeps one plain caption line when the row has no products, however narrow', () => {
    const photo = { ...product('i1', 'Oak shelf', 3), type: 'image' } as Row;
    const g = fieldGeometry([photo], look('grid'), 360, ASSETS);
    expect(g.boxes[0].h - g.boxes[0].mh).toBeLessThan(CATALOG_TILE_CAPTION);
  });

  describe('drawn', () => {
    beforeEach(() => {
      vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(360);
    });
    afterEach(() => vi.restoreAllMocks());

    it('wraps a long name onto two lines in a product’s card and in a card beside it', async () => {
      const photo = {
        ...product('i1', 'A very long name for a photo of an oak shelf', 3),
        type: 'image',
        cover_asset_id: 'i1-original',
      } as Row;
      const assets = new Map(ASSETS).set('i1', [asset('i1', 'original', 'origi1')]);
      const { container } = setup('grid', true, [...items, photo], assets);
      await flush();
      for (const [id, title] of [
        ['p1', LONG],
        ['i1', String(photo.title)],
      ]) {
        const cell = cellOf(container, id)!;
        const frame = cell.querySelector<HTMLElement>('.card-frame')!;
        const caption = frame.querySelector<HTMLElement>('[data-catalog-caption]')!;
        const name = within(caption).getByText(title);
        expect(name.className).toMatch(/line-clamp-2/);
        expect(name.className).not.toMatch(/\btruncate\b/);
        expect(name.parentElement!.style.height).toBe(`${2 * CATALOG.name}px`);
        // Brand · Category (or the site) above, the name below: all inside the card.
        expect(caption.children.length).toBe(2);
      }
      // The price stays whole beside the first line.
      const price = cellOf(container, 'p1')!.querySelector<HTMLElement>('[data-price]')!;
      expect(price.textContent).toBe('$89');
    });
  });
});

describe('phase-9 visual QA', () => {
  const base = {
    created_at: new Date(Date.UTC(2026, 9, 4)).toISOString(),
    deleted_at: null,
    purged_at: null,
    favorite: false,
    archived: false,
    pin_key: null,
    cover_asset_id: null,
    source_url: null,
    source_domain: null,
  };
  const note = {
    ...base,
    id: 'n1',
    type: 'note',
    title: 'Packing list',
    body_md: 'socks chargers the good camera',
  } as Row;
  const untitled = {
    ...base,
    id: 'n2',
    type: 'note',
    title: null,
    body_md: 'Measure the alcove before ordering',
  } as Row;
  const link = {
    ...base,
    id: 'l1',
    type: 'bookmark',
    title: 'How to light a small room',
    source_url: 'https://interiors.example.org/light',
    source_domain: 'interiors.example.org',
  } as Row;
  const count = (root: ParentNode, id: string, words: string) =>
    cellOf(root, id)!.textContent!.split(words).length - 1;

  it('lets a bento caption be the tile’s only label: no site pill or heading under it (Q1)', async () => {
    const { container } = setup('bento', true, [note, untitled, link], new Map());
    await flush();
    // The caption laid over the tile says the name; the face under it does not say it again.
    expect(count(container, 'n1', 'Packing list')).toBe(1);
    expect(count(container, 'n1', 'socks chargers the good camera')).toBe(1);
    expect(count(container, 'l1', 'How to light a small room')).toBe(1);
    expect(count(container, 'l1', 'interiors.example.org')).toBe(0);
    // A note without a title: its words are its label, not also a caption over them.
    expect(count(container, 'n2', 'Measure the alcove before ordering')).toBe(1);
  });

  it('keeps a short note’s words full size in a masonry row, where its tile is only as tall as they are (phase-9 integrator)', async () => {
    for (const items of [
      [note, untitled],
      [ITEMS[0], note, untitled],
    ]) {
      for (const captions of [false, true]) {
        const { container, unmount } = setup('masonry', captions, items);
        await flush();
        for (const id of ['n1', 'n2']) {
          const cell = cellOf(container, id)!;
          // Its box is short (one line of words), but its words are not the small tiles' 8 px.
          expect(cell.querySelector('[class*="text-[8px]"]'), `${id} ${captions}`).toBeNull();
          expect(cell.textContent).toContain(id === 'n1' ? 'socks chargers' : 'Measure the alcove');
        }
        unmount();
      }
    }
  });

  it('says a note’s title once where its caption sits under it, in a row without products (phase-9 integrator)', async () => {
    const titleOnly = { ...note, id: 'n3', title: 'Call the framer', body_md: null } as Row;
    for (const layout of ['row', 'rows2', 'grid', 'film', 'masonry'] as RowLayout[]) {
      const { container, unmount } = setup(layout, true, [note, untitled, titleOnly], new Map());
      await flush();
      // The caption under the tile names it; the note on the tile does not head itself again.
      expect(count(container, 'n1', 'Packing list'), layout).toBe(1);
      expect(count(container, 'n1', 'socks chargers the good camera'), layout).toBe(1);
      // A note without a title, or with only a title, is its words: no caption repeats them.
      expect(count(container, 'n2', 'Measure the alcove before ordering'), layout).toBe(1);
      expect(count(container, 'n3', 'Call the framer'), layout).toBe(1);
      unmount();
    }
  });

  it('keeps the select circle’s corner of a note clear of its words (Q smaller)', async () => {
    for (const layout of ['grid', 'row', 'masonry', 'bento'] as RowLayout[]) {
      const { container, unmount } = setup(layout, false, [note, untitled], new Map());
      await flush();
      for (const id of ['n1', 'n2']) {
        const cell = cellOf(container, id)!;
        const room = cell.querySelector<HTMLElement>('[data-select-room]');
        expect(room, `${layout} ${id}`).not.toBeNull();
        // The first block of words (the heading, else the text) floats the room top right.
        expect(room!.style.float).toBe('right');
        const w = parseFloat(room!.style.width);
        const h = parseFloat(room!.style.height);
        expect(PAPER_PAD.x + w).toBeGreaterThanOrEqual(SELECT_CORNER.inset + SELECT_CORNER.size);
        expect(PAPER_PAD.y + h).toBeGreaterThanOrEqual(SELECT_CORNER.inset + SELECT_CORNER.size);
        const words = room!.parentElement!;
        expect(words.firstElementChild).toBe(room);
        // A heading clamps (a -webkit-box, where a float would not float): the room is the text's.
        expect(words.className).not.toMatch(/line-clamp/);
        // The select circle itself sits where the room is kept.
        const check = cell.querySelector<HTMLElement>('button[aria-label]')!;
        expect(check.className).toMatch(/\btop-2\b/);
        expect(check.className).toMatch(/\bright-2\b/);
        expect(check.className).toMatch(/\bsize-6\b/);
      }
      unmount();
    }
  });

  it('gives a long product name two lines in a bento tile with room for them (Q bento)', async () => {
    const LONG = 'Painted Porcelain Teapot with a Bamboo Handle and a Matching Saucer';
    const items = [product('p1', LONG, 1), ITEMS[1]];
    const { container } = setup('bento', true, items);
    await flush();
    const g = fieldGeometry(
      items,
      { layout: 'bento', size: 2, aspect: 'natural', captions: true },
      900,
      ASSETS,
    );
    for (const [id, title, two] of [
      ['p1', LONG, true],
      ['p2', 'Air Force 1', false],
    ] as const) {
      const box = g.boxes.find((b) => b.id === id)!;
      const cell = cellOf(container, id)!;
      const caption = cell.querySelector<HTMLElement>('[data-catalog-caption]')!;
      const name = within(caption).getByText(title);
      const line = name.parentElement!;
      expect(line.style.height).toBe(`${(two ? 2 : 1) * CATALOG.name}px`);
      expect(name.className).toMatch(two ? /line-clamp-2/ : /\btruncate\b/);
      // The plate gives up exactly the caption's room, so nothing is cut at the foot.
      const plate = cell.querySelector<HTMLElement>('.catalog-plate')!;
      const room = two ? CATALOG_TILE_CAPTION + CATALOG.name : CATALOG_TILE_CAPTION;
      expect(plate.style.height).toBe(`${box.mh - room - CATALOG.inset}px`);
    }
  });
});
