// @vitest-environment jsdom
// vitest:drag_lift (WP-10.15): the card under the pointer keeps the shape of its layout (a list
// line stays a line, a film frame a frame) and takes the size of the slot it would drop into; the
// slot is read from the placeholder the target container draws for it. A selection's sheets
// behind it have the frame's own corners (d2-drag, V1g).
import type { Row } from '@saver/extension/sync/merge';
import { cleanup, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AppContext, type AppState } from '@/ui/app/context';
import { TipProvider } from '@/ui/kit/popover';
import { UiContext, type UiState } from '@/ui/library/ui-state';
import { ASIDE_SIZE, asideSlot, LiftedCard } from './LiftedCard';
import { cellRects } from './cells';
import { slotOf, type Slot } from './slot';

vi.mock('@/data/library', () => ({ useItemStatus: () => null }));

beforeEach(() => {
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe() {}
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

const app = {
  library: {
    assets: new Map(),
    products: new Map(),
    auctions: new Map(),
    index: { collections: [], memberships: new Map() },
  },
  organize: {},
  notify: vi.fn(),
  cache: { url: () => new Promise<string>(() => {}) },
} as unknown as AppState;

const ITEM = {
  id: 'i1',
  type: 'image',
  title: 'Brass lamp',
  favorite: false,
  archived: false,
  pin_key: null,
  deleted_at: null,
} as Row;

function lift(props: Partial<Parameters<typeof LiftedCard>[0]> = {}) {
  const tree = (more: Partial<Parameters<typeof LiftedCard>[0]>) => (
    <AppContext.Provider value={app}>
      <UiContext.Provider value={{} as UiState}>
        <TipProvider>
          <LiftedCard
            item={ITEM}
            count={1}
            width={240}
            height={60}
            natural={false}
            variant="tile"
            {...props}
            {...more}
          />
        </TipProvider>
      </UiContext.Provider>
    </AppContext.Provider>
  );
  const view = render(tree({}));
  return { ...view, retarget: (target: Slot | null) => view.rerender(tree({ target })) };
}

describe('the lifted card', () => {
  it('keeps the shape of its layout', () => {
    const list = lift({ variant: 'list' });
    expect(list.container.querySelector('.page-list-line')).not.toBeNull();
    cleanup();
    const film = lift({ variant: 'film', width: 150, height: 100 });
    expect(film.container.querySelector('.card-frame')?.className).toMatch(/rounded-\[3px\]/);
  });

  it('takes the size and shape of the slot it would drop into', () => {
    const { container } = lift({
      variant: 'list',
      target: { width: 160, height: 160, variant: 'tile', natural: false, fitted: false },
    });
    const host = container.querySelector<HTMLElement>('[data-lifted] [data-item]')!;
    expect(host.style.width).toBe('160px');
    expect(host.style.height).toBe('160px');
    expect(container.querySelector('.page-list-line')).toBeNull();
  });
});

describe('the sheets behind a lifted selection', () => {
  // The corners the page's CSS gives each frame (styles.css, faces/index.tsx frameClass): a card's
  // --radius-card, a catalog card's 1.6 times that, a film frame's 3 px. The sheets' own rule is
  // the card's radius, so a catalog card's sheets poked out at its corners (tears sweep, V1g).
  const RADII = `
    .page-lifted-sheet { border-top-left-radius: 10px; border-top-right-radius: 10px;
      border-bottom-right-radius: 10px; border-bottom-left-radius: 10px; }
    .card-frame { border-top-left-radius: 10px; border-top-right-radius: 10px;
      border-bottom-right-radius: 10px; border-bottom-left-radius: 10px; }
    .card-frame.catalog-frame { border-top-left-radius: 16px; border-top-right-radius: 16px;
      border-bottom-right-radius: 16px; border-bottom-left-radius: 16px; }`;
  let sheet: HTMLStyleElement;
  beforeEach(() => {
    sheet = document.createElement('style');
    sheet.textContent = RADII;
    document.head.append(sheet);
  });
  afterEach(() => sheet.remove());

  const corners = (el: Element) => {
    const s = getComputedStyle(el);
    return [
      s.borderTopLeftRadius,
      s.borderTopRightRadius,
      s.borderBottomRightRadius,
      s.borderBottomLeftRadius,
    ];
  };

  it.each([
    ['a catalog card', { ...ITEM, id: 'p1', type: 'product' } as Row, '16px'],
    ['a card', ITEM, '10px'],
  ])('follow the frame of %s', (_, item, radius) => {
    const { container } = lift({ item, count: 3, width: 200, height: 200 });
    const frame = container.querySelector('.page-lifted-card .card-frame')!;
    expect(corners(frame)).toEqual(Array(4).fill(radius));
    const sheets = container.querySelectorAll('.page-lifted-sheet');
    expect(sheets).toHaveLength(2);
    for (const s of sheets) expect(corners(s)).toEqual(Array(4).fill(radius));
  });
});

describe('the lifted card between slots', () => {
  it('eases to a new slot without starting its lift again (no wobble)', () => {
    const tile = (width: number, height: number): Slot => ({
      width,
      height,
      variant: 'tile',
      natural: false,
      fitted: false,
    });
    const { container, retarget } = lift({ target: tile(160, 160) });
    const card = container.querySelector('.page-lifted-card');
    const host = container.querySelector('[data-lifted] [data-item]');
    expect(card).not.toBeNull();
    retarget(tile(200, 120));
    retarget(tile(140, 180));
    // The same card and the same lift: only its size moves on.
    expect(container.querySelector('.page-lifted-card')).toBe(card);
    expect(container.querySelector('[data-lifted] [data-item]')).toBe(host);
    expect(container.querySelector<HTMLElement>('[data-lifted]')!.style.width).toBe('140px');
  });

  it('waits beside the pointer as a small token over a collection outside the page', () => {
    // 2026-11-29: over a sidebar row the card must not hide the row it would drop on.
    const { container } = lift({ width: 240, height: 320, aside: true });
    const box = container.querySelector<HTMLElement>('[data-lifted]')!;
    expect(box.hasAttribute('data-aside')).toBe(true);
    // Its proportions, at most ASIDE_SIZE on its longest side; a small card keeps its size.
    expect(box.style.width).toBe(`${Math.round((240 * ASIDE_SIZE) / 320)}px`);
    expect(box.style.height).toBe(`${ASIDE_SIZE}px`);
    const line: Slot = { width: 60, height: 40, variant: 'list', natural: false, fitted: false };
    expect(asideSlot(line)).toEqual(line);
  });
});

describe('cell rects', () => {
  it('are where the layout puts the cells, not where a slide draws them now', () => {
    const root = document.createElement('div');
    root.innerHTML = `
      <div data-field="">
        <div data-cell="i1" data-index="0"></div>
        <div data-cell="i2" data-index="1"></div>
      </div>`;
    const field = root.firstElementChild as HTMLElement;
    field.getBoundingClientRect = () => new DOMRect(100, 50, 600, 300);
    const place = (el: Element, left: number, top: number) => {
      const props = {
        offsetParent: field,
        offsetLeft: left,
        offsetTop: top,
        offsetWidth: 120,
        offsetHeight: 90,
      };
      for (const [k, v] of Object.entries(props)) Object.defineProperty(el, k, { value: v });
      // Mid-slide: drawn 40 px away from its place.
      (el as HTMLElement).getBoundingClientRect = () =>
        new DOMRect(100 + left + 40, 50 + top, 120, 90);
    };
    const [a, b] = root.querySelectorAll('[data-cell]');
    place(a, 0, 0);
    place(b, 140, 0);
    expect(cellRects(root)).toEqual([
      { id: 'i1', index: 0, left: 100, top: 50, right: 220, bottom: 140 },
      { id: 'i2', index: 1, left: 240, top: 50, right: 360, bottom: 140 },
    ]);
  });
});

describe('slotOf', () => {
  it('reads the placeholder of the dragged card in a container', () => {
    const root = document.createElement('div');
    root.dataset.variant = 'film';
    root.innerHTML = `
      <div data-cell="i9" style="width: 120px; height: 110px"></div>
      <div data-cell="i1" data-moving="" style="width: 150px; height: 130px">
        <div class="page-placeholder" style="height: 100px"></div>
      </div>`;
    expect(slotOf(root, 'i1')).toEqual({
      width: 150,
      height: 100,
      variant: 'film',
      natural: false,
      fitted: false,
    });
    expect(slotOf(root, 'i2')).toBeNull();
    root.dataset.natural = '';
    expect(slotOf(root, 'i1')?.natural).toBe(true);
    // A natural masonry row of tiles sizes a note's tile to its words (phase-10 R1).
    root.dataset.fitted = '';
    expect(slotOf(root, 'i1')?.fitted).toBe(true);
  });
});
