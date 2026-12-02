// vitest:page_layouts (WP-10.14, ADR-0013 §3; WP-10.23): the geometry of the nine row layouts at
// the five sizes. Every layout places every item once, in order, without overlaps, on whole
// pixels. How rows fit their width (narrow Bento, the Pile, Two rows and Gallery filling the row,
// the compact film strip) is vitest:page_row_fit.
import { describe, expect, it } from 'vitest';
import { masonry } from '@/ui/library/layout';
import {
  ROW_LAYOUTS,
  SCROLLING_LAYOUTS,
  STACK_VISIBLE,
  bandSlots,
  layoutRow,
  type Box,
  type LayoutItem,
  type RowLayout,
} from './layouts';

const items = (aspects: (number | null)[]): LayoutItem[] =>
  aspects.map((aspect, i) => ({ id: `i${i}`, aspect }));
const many = (n: number, aspect: number | null = 1) =>
  items(Array.from({ length: n }, (_, i) => (aspect === null ? [0.7, 1, 1.6][i % 3] : aspect)));

function overlaps(a: Box, b: Box): boolean {
  return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
}

describe('every layout', () => {
  it.each(ROW_LAYOUTS.flatMap((l) => [0, 2, 4].map((size) => [l, size] as const)))(
    '%s at size %i places each item once, in order, on whole pixels',
    (layout, size) => {
      const list = many(23, null);
      const g = layoutRow(layout, list, { width: 960, size, caption: 40 });
      expect(g.boxes.map((b) => b.id)).toEqual(list.map((i) => i.id));
      for (const b of g.boxes) {
        for (const v of [b.x, b.y, b.w, b.h, b.mh]) expect(Number.isInteger(v)).toBe(true);
        expect(b.w).toBeGreaterThan(0);
        expect(b.mh).toBeGreaterThan(0);
        expect(b.mh).toBeLessThanOrEqual(b.h);
        expect(b.x + b.w).toBeLessThanOrEqual(g.width);
        expect(b.y + b.h).toBeLessThanOrEqual(g.height);
      }
      if (layout !== 'stack') {
        for (let i = 0; i < g.boxes.length; i++) {
          for (let j = i + 1; j < g.boxes.length; j++) {
            expect(overlaps(g.boxes[i], g.boxes[j]), `${i} and ${j}`).toBe(false);
          }
        }
      }
      expect(g.scrolls).toBe(SCROLLING_LAYOUTS.has(layout));
      if (!g.scrolls) expect(g.width).toBeLessThanOrEqual(960);
    },
  );

  it.each(ROW_LAYOUTS)('%s is empty without items', (layout) => {
    expect(layoutRow(layout, [], { width: 800, size: 2 })).toMatchObject({
      boxes: [],
      height: 0,
    });
  });

  it('clamps the size and survives a zero width', () => {
    const a = layoutRow('row', many(2), { width: 500, size: -3 });
    const b = layoutRow('row', many(2), { width: 500, size: 0 });
    expect(a).toEqual(b);
    expect(layoutRow('row', many(2), { width: 500, size: 99 })).toEqual(
      layoutRow('row', many(2), { width: 500, size: 4 }),
    );
    const g = layoutRow('grid', many(3), { width: 0, size: 2 });
    expect(g.boxes.every((x) => x.w >= 1)).toBe(true);
  });

  it('grows with the size', () => {
    // The compact film strip keeps its small frames at every size.
    for (const layout of ROW_LAYOUTS.filter((l) => l !== 'filmstrip')) {
      const small = layoutRow(layout, many(4), { width: 1200, size: 0 });
      const large = layoutRow(layout, many(4), { width: 1200, size: 4 });
      expect(large.boxes[0].w, layout).toBeGreaterThanOrEqual(small.boxes[0].w);
      expect(large.boxes[0].mh, layout).toBeGreaterThan(small.boxes[0].mh);
    }
  });
});

describe('row (one line)', () => {
  it('keeps proportions at one height and scrolls sideways', () => {
    const g = layoutRow('row', items([1, 2, 0.5]), { width: 300, size: 2, gap: 10 });
    expect(g.boxes).toEqual([
      { id: 'i0', x: 0, y: 0, w: 200, h: 200, mh: 200 },
      { id: 'i1', x: 210, y: 0, w: 400, h: 200, mh: 200 },
      { id: 'i2', x: 620, y: 0, w: 100, h: 200, mh: 200 },
    ]);
    expect(g.width).toBe(720);
    expect(g.height).toBe(200);
  });

  it('clamps extreme proportions, and a missing one is square', () => {
    const g = layoutRow('row', items([10, 0.1, null]), { width: 300, size: 2, gap: 10 });
    expect(g.boxes.map((b) => b.w)).toEqual([480, 100, 200]);
  });

  it('uses the row aspect over the items, and adds captions under the media', () => {
    const g = layoutRow('row', items([2, 0.5]), {
      width: 300,
      size: 2,
      gap: 10,
      aspect: 'portrait',
      caption: 36,
    });
    expect(g.boxes.map((b) => [b.w, b.mh, b.h])).toEqual([
      [160, 200, 236],
      [160, 200, 236],
    ]);
    expect(g.height).toBe(236);
  });
});

describe('rows2 (two lines)', () => {
  it('fills columns top then bottom', () => {
    const g = layoutRow('rows2', items([1, 1, 2, 2, 1]), { width: 300, size: 2, gap: 10 });
    expect(g.boxes.map((b) => [b.id, b.x, b.y])).toEqual([
      ['i0', 0, 0],
      ['i1', 0, 166],
      ['i2', 166, 0],
      ['i3', 166, 166],
      ['i4', 488, 0],
    ]);
    expect(g.boxes[2].w).toBe(312);
    expect(g.boxes[2].w).toBe(g.boxes[3].w);
    expect(g.height).toBe(156 * 2 + 10);
    expect(g.width).toBe(488 + 156);
  });

  it('is one line high with one item (grown toward the width, at most 1.25×)', () => {
    expect(layoutRow('rows2', many(1), { width: 300, size: 2 }).height).toBe(195);
  });
});

describe('grid (gallery)', () => {
  it('wraps uniform tiles in as many columns as fit the target width', () => {
    const g = layoutRow('grid', many(7), { width: 920, size: 2, gap: 20 });
    // (920 + 20) / (212 + 20) = 4.05 -> 4 columns of 215 px.
    expect(new Set(g.boxes.map((b) => b.w))).toEqual(new Set([215]));
    expect(g.boxes.slice(0, 5).map((b) => [b.x, b.y])).toEqual([
      [0, 0],
      [235, 0],
      [470, 0],
      [705, 0],
      [0, 235],
    ]);
    expect(g.height).toBe(215 * 2 + 20);
  });

  it.each([
    ['square', 200],
    ['portrait', 250],
    ['landscape', 150],
    ['natural', 200],
  ] as const)('a %s tile of 200 px is %i px high', (aspect, h) => {
    const g = layoutRow('grid', many(1, 1.7), { width: 200, size: 2, aspect });
    expect(g.boxes[0].mh).toBe(h);
  });
});

describe('bento', () => {
  const allowed = (cell: number, gap: number) =>
    new Set([1, 2].map((n) => n * cell + (n - 1) * gap));

  it('uses four columns on a narrow page and six on a wide one', () => {
    const narrow = layoutRow('bento', many(12), { width: 560, size: 2, gap: 8 });
    const wide = layoutRow('bento', many(14), { width: 1400, size: 2, gap: 8 });
    const columns = (g: ReturnType<typeof layoutRow>) => {
      const cell = Math.min(...g.boxes.flatMap((b) => [b.w, b.h]));
      return Math.round((g.width + 8) / (cell + 8));
    };
    expect(columns(narrow)).toBe(4);
    expect(columns(wide)).toBe(6);
  });

  it.each([
    [560, 4],
    [560, 6],
    [560, 10],
    [1400, 7],
    [1400, 14],
    [1400, 21],
  ])('tiles %i px with %i items with no holes', (width, n) => {
    const g = layoutRow('bento', many(n, null), { width, size: 2, gap: 8 });
    const cell = Math.min(...g.boxes.map((b) => b.w), ...g.boxes.map((b) => b.h));
    const spans = allowed(cell, 8);
    let area = 0;
    for (const b of g.boxes) {
      expect(spans.has(b.w)).toBe(true);
      expect(spans.has(b.h)).toBe(true);
      area += Math.round((b.w + 8) / (cell + 8)) * Math.round((b.h + 8) / (cell + 8));
    }
    const columns = Math.round((g.width + 8) / (cell + 8));
    const rows = Math.round((g.height + 8) / (cell + 8));
    expect(area).toBe(columns * rows);
    expect(g.width).toBeLessThanOrEqual(width);
  });

  it('places any count, and a short tail stays inside two rows', () => {
    for (let n = 1; n <= 30; n++) {
      const g = layoutRow('bento', many(n), { width: 700, size: 2 });
      expect(g.boxes).toHaveLength(n);
    }
  });

  it('gives wide items wide cells and tall items tall cells', () => {
    const wide = layoutRow('bento', items([2, 2, 2, 2, 2, 2]), { width: 560, size: 2, gap: 8 });
    const tall = layoutRow('bento', items([0.5, 0.5, 0.5, 0.5]), { width: 560, size: 2, gap: 8 });
    const ratio = (g: ReturnType<typeof layoutRow>) =>
      g.boxes.filter((b) => b.w > b.h).length - g.boxes.filter((b) => b.h > b.w).length;
    expect(ratio(wide)).toBeGreaterThan(0);
    expect(ratio(tall)).toBeLessThanOrEqual(0);
    expect(tall.boxes.some((b) => b.h > b.w)).toBe(true);
  });

  it('reads a drawn band as slots in reading order, and refuses a broken one', () => {
    expect(bandSlots('AABC/AADD')).toEqual([
      [0, 0, 2, 2],
      [2, 0, 1, 1],
      [3, 0, 1, 1],
      [2, 1, 2, 1],
    ]);
    expect(() => bandSlots('ABA/CCC')).toThrow(/not a rectangle/);
  });

  it('is the same for the same input', () => {
    const list = many(17, null);
    expect(layoutRow('bento', list, { width: 900, size: 1 })).toEqual(
      layoutRow('bento', list, { width: 900, size: 1 }),
    );
  });
});

describe('film', () => {
  it('shows uniform 3:2 frames on one line', () => {
    const g = layoutRow('film', items([0.5, 2, null]), { width: 300, size: 2, gap: 10 });
    expect(g.boxes.map((b) => [b.x, b.w, b.mh])).toEqual([
      [0, 252, 168],
      [262, 252, 168],
      [524, 252, 168],
    ]);
    expect(g.width).toBe(776);
  });
});

describe('masonry', () => {
  it('is the library masonry at the size width', () => {
    const list = items([1, 0.5, 2, 1.25, 0.8]);
    const g = layoutRow('masonry', list, { width: 800, size: 2, gap: 18, caption: 30 });
    const m = masonry(list.length, (i, w) => Math.round(w / list[i].aspect!) + 30, 800, 236, 18);
    expect(g.boxes.map((b) => [b.x, b.y, b.w, b.h])).toEqual(
      m.placed.map((p) => [p.x, p.y, p.w, p.h]),
    );
    expect(g.boxes.every((b) => b.h - b.mh === 30)).toBe(true);
    expect(g.height).toBe(m.height - 18);
  });
});

describe('list', () => {
  it('stacks full-width rows', () => {
    const g = layoutRow('list', many(3), { width: 640, size: 2, gap: 12 });
    expect(g.boxes.map((b) => [b.x, b.y, b.w, b.h, b.mh])).toEqual([
      [0, 0, 640, 72, 72],
      [0, 76, 640, 72, 72],
      [0, 152, 640, 72, 72],
    ]);
    expect(g.height).toBe(224);
  });
});

describe('stack (the Pile)', () => {
  it('lays the first cards on one another and tucks the rest under the last', () => {
    const g = layoutRow('stack', many(8), { width: 900, size: 2 });
    const shown = g.boxes.filter((b) => !b.hidden);
    expect(shown).toHaveLength(STACK_VISIBLE);
    expect(shown.map((b) => b.z)).toEqual([3, 2, 1]);
    const last = shown[STACK_VISIBLE - 1];
    for (const b of g.boxes.filter((x) => x.hidden)) {
      expect([b.x, b.y, b.z]).toEqual([last.x, last.y, 0]);
    }
  });

  it('narrows the pile to fit the page', () => {
    const g = layoutRow('stack', many(5), { width: 120, size: 4 });
    expect(g.width).toBeLessThanOrEqual(120);
  });

  it('holds one card without rotation', () => {
    const g = layoutRow('stack', many(1), { width: 600, size: 2 });
    expect(g.boxes[0]).toMatchObject({ x: 0, y: 0, r: 0, z: 1 });
  });
});

describe('layout names', () => {
  it('are the eight of ADR-0013, the compact film strip of WP-10.23 and the link list', () => {
    expect([...ROW_LAYOUTS]).toEqual<RowLayout[]>([
      'row',
      'rows2',
      'grid',
      'bento',
      'film',
      'masonry',
      'list',
      'stack',
      'filmstrip',
      'links',
    ]);
  });

  it('lays a link list as tight lines the row is wide', () => {
    const g = layoutRow('links', [{ id: 'a' }, { id: 'b' }] as never, { width: 600, size: 1 });
    expect(g.boxes.map((b) => [b.y, b.w, b.h])).toEqual([
      [0, 600, 34],
      [36, 600, 34],
    ]);
    expect(g.scrolls).toBe(false);
  });
});
