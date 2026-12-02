// vitest:page_items (WP-10.14, ADR-0013 §3): row layouts with few items. Two rows with items that
// fit the width side by side stay one line instead of a narrow column; an open stack shows every
// card upright, in lines that wrap at the page's width.
import { describe, expect, it } from 'vitest';
import { layoutRow, STACK_VISIBLE } from '@/core/page/layouts';

const items = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `i${i}`, aspect: 1 }));

describe('two rows', () => {
  it('fill across while the items fit the width', () => {
    const g = layoutRow('rows2', items(2), { width: 900, size: 2, gap: 14 });
    expect(g.boxes.map((b) => b.y)).toEqual([0, 0]);
    expect(g.boxes[1].x).toBeGreaterThan(g.boxes[0].x);
    expect(g.height).toBe(g.boxes[0].h);
  });

  it('go to two lines once one line would overflow', () => {
    const g = layoutRow('rows2', items(12), { width: 900, size: 2, gap: 14 });
    expect(new Set(g.boxes.map((b) => b.y)).size).toBe(2);
    expect(g.width).toBeGreaterThan(900);
  });
});

describe('an open stack', () => {
  it('shows every card upright, wrapping at the width', () => {
    const n = STACK_VISIBLE + 4;
    const g = layoutRow('stack', items(n), { width: 600, size: 2, gap: 14, open: true });
    expect(g.boxes).toHaveLength(n);
    expect(g.boxes.every((b) => !b.hidden && !b.r)).toBe(true);
    expect(Math.max(...g.boxes.map((b) => b.x + b.w))).toBeLessThanOrEqual(600);
    expect(new Set(g.boxes.map((b) => b.y)).size).toBeGreaterThan(1);
    // No two cards overlap.
    for (const a of g.boxes) {
      for (const b of g.boxes) {
        if (a === b) continue;
        const apart = a.x + a.w <= b.x || b.x + b.w <= a.x || a.y + a.h <= b.y || b.y + b.h <= a.y;
        expect(apart).toBe(true);
      }
    }
    expect(g.height).toBe(Math.max(...g.boxes.map((b) => b.y + b.h)));
  });

  it('is a fan when closed, with the rest hidden under it', () => {
    const g = layoutRow('stack', items(STACK_VISIBLE + 2), { width: 600, size: 2 });
    expect(g.boxes.filter((b) => b.hidden)).toHaveLength(2);
  });
});

// A short row fills its width (2026-11-29, the user: "other stuff should resize too to optimal
// layout"; the "Projects" row of one card left most of the page empty). Tiles that do not reach
// the row's width grow together (at most 1.25×, proportions kept), then widen a little: no wider
// than 2:1 or the picture's own proportion (review 2026-11-29: a 4:1 banner cropped a portrait
// to a strip). A chosen shape, film frames and catalog plates only grow. A lone card is a feature
// card: its picture whole, at its own proportion, its words beside it.
describe('a short row', () => {
  const right = (g: ReturnType<typeof layoutRow>) => Math.max(...g.boxes.map((b) => b.x + b.w));
  const portrait = { id: 'p', aspect: 0.75 };
  const landscape = { id: 'l', aspect: 1.5 };

  it.each([
    ['row', 1100],
    ['rows2', 1100],
    ['grid', 1100],
    ['row', 700],
    ['row', 358],
  ] as const)(
    'draws one portrait photo in a %s at %i px whole, as a feature card',
    (layout, width) => {
      const g = layoutRow(layout, [portrait], { width, size: 2, gap: 14, caption: 30 });
      const [b] = g.boxes;
      // The card takes the row; its picture keeps the photo's own 3:4, so nothing is cropped.
      expect(b).toMatchObject({ x: 0, y: 0, w: width });
      expect(b.mw).toBeDefined();
      expect(Math.abs(b.mw! / b.mh - 0.75)).toBeLessThan(0.01);
      expect(b.mw!).toBeLessThan(width * 0.6);
      // Never absurdly large: at most 1.25× the size's media height; the words beside, not under.
      expect(b.mh).toBeLessThanOrEqual(Math.round((layout === 'rows2' ? 156 : 270) * 1.25));
      expect(b.h).toBe(b.mh);
    },
  );

  it('is the user’s Projects row: one portrait card in One row, about 188 × 250 beside its words', () => {
    const g = layoutRow('row', [{ id: 'vinyl', aspect: 736 / 981 }], { width: 930, size: 2 });
    expect(g.boxes[0]).toMatchObject({ w: 930, mh: 250, h: 250, mw: 188 });
  });

  it('keeps a lone card a plain tile when its picture already takes most of the row', () => {
    // A square at 1.25× is 195 px of 300: no room for words beside it; it widens to the edge.
    const g = layoutRow('rows2', items(1), { width: 300, size: 2 });
    expect(g.boxes[0].mw).toBeUndefined();
    expect(g.boxes[0]).toMatchObject({ x: 0, w: 300, mh: 195 });
  });

  it.each([
    [2, 1100],
    [3, 1100],
    [2, 700],
    [3, 700],
  ])('widens %i natural tiles at %i px no further than 2:1 or their own shape', (n, width) => {
    const list = [portrait, landscape, { id: 's', aspect: 1 }].slice(0, n);
    const g = layoutRow('row', list, { width, size: 2, gap: 14, caption: 30 });
    expect(g.boxes.every((b) => b.y === 0 && b.mw === undefined)).toBe(true);
    const mh = g.boxes[0].mh;
    expect(new Set(g.boxes.map((b) => b.mh))).toEqual(new Set([mh]));
    expect(mh).toBeLessThanOrEqual(250);
    g.boxes.forEach((b, i) => {
      expect(b.w / b.mh).toBeLessThanOrEqual(Math.max(2, list[i].aspect) + 0.01);
      // Never narrower than its picture at that height.
      expect(b.w / b.mh).toBeGreaterThanOrEqual(list[i].aspect - 0.01);
      expect(b.h - b.mh).toBe(30);
    });
    for (let i = 1; i < n; i++)
      expect(g.boxes[i].x - (g.boxes[i - 1].x + g.boxes[i - 1].w)).toBe(14);
    expect(right(g)).toBeLessThanOrEqual(width);
  });

  it('fills to the edge when the caps allow it, and leaves the rest when they do not', () => {
    // Three at 700 px: 2:1 caps (or their own) reach the edge.
    const three = layoutRow('row', [portrait, landscape, { id: 's', aspect: 1 }], {
      width: 700,
      size: 2,
      gap: 14,
    });
    expect(right(three)).toBe(700);
    // Two at 1100 px: 2:1 at 250 px is 500 each, so 1014 of 1100; the rest stays at the right.
    const two = layoutRow('row', [portrait, { id: 's', aspect: 1 }], {
      width: 1100,
      size: 2,
      gap: 14,
    });
    expect(two.boxes.map((b) => b.w)).toEqual([500, 500]);
    expect(right(two)).toBe(1014);
  });

  it('keeps proportions while growing alone fills the line', () => {
    // Three 1.5 tiles at 156 px need 1.24× to reach 900 px: kept as they are.
    const kept = layoutRow(
      'rows2',
      items(3).map((i) => ({ ...i, aspect: 1.5 })),
      {
        width: 900,
        size: 2,
        gap: 14,
      },
    );
    for (const b of kept.boxes) expect(Math.abs(b.w / b.mh - 1.5)).toBeLessThan(0.02);
    expect(right(kept)).toBe(900);
  });

  it.each(['square', 'portrait', 'landscape'] as const)(
    'keeps the %s shape a row chose: its tiles only grow, at the left',
    (aspect) => {
      const shape = { square: 1, portrait: 0.8, landscape: 4 / 3 }[aspect];
      for (const n of [1, 2, 3]) {
        const g = layoutRow('row', items(n), { width: 1100, size: 2, gap: 14, aspect });
        for (const b of g.boxes) {
          expect(b.mw).toBeUndefined();
          expect(Math.abs(b.w / b.mh - shape)).toBeLessThan(0.02);
          expect(b.mh).toBe(250);
        }
        expect(g.boxes[0].x).toBe(0);
      }
    },
  );

  it('keeps film frames 3:2 when they grow', () => {
    for (const n of [1, 2, 3]) {
      const g = layoutRow('film', items(n), { width: 1100, size: 2, gap: 14 });
      for (const b of g.boxes) {
        expect(b.mw).toBeUndefined();
        expect(Math.abs(b.w / b.mh - 1.5)).toBeLessThan(0.02);
      }
    }
  });

  it('shares the width in a gallery with fewer items than columns, up to 2:1', () => {
    const g = layoutRow('grid', items(3), { width: 1100, size: 2, gap: 14 });
    const widths = g.boxes.map((b) => b.w);
    expect(Math.max(...widths) - Math.min(...widths)).toBeLessThanOrEqual(1);
    expect(right(g)).toBe(1100);
    // A full gallery's tile is the one these grow from: (1100 + 14) / (212 + 14) = 5 columns.
    const full = layoutRow('grid', items(10), { width: 1100, size: 2, gap: 14 });
    expect(g.boxes[0].mh).toBeLessThanOrEqual(Math.round(full.boxes[0].mh * 1.25));
    for (const b of g.boxes) expect(b.w / b.mh).toBeLessThanOrEqual(2.01);
  });

  it('gives a bento of one or two items whole bands across the row', () => {
    for (const width of [700, 1100]) {
      // The bento's cells are whole pixels, so it may end a few px short of the row.
      const one = layoutRow('bento', items(1), { width, size: 2, gap: 8 });
      expect(one.boxes[0]).toMatchObject({ x: 0, y: 0, w: one.width });
      expect(width - one.width).toBeLessThan(6);
      expect(one.boxes[0].w / one.boxes[0].h).toBeLessThanOrEqual(3.1);
      const two = layoutRow('bento', items(2), { width, size: 2, gap: 8 });
      expect(right(two)).toBe(two.width);
      expect(width - two.width).toBeLessThan(6);
      expect(two.boxes.every((b) => b.y === 0)).toBe(true);
    }
  });

  it('keeps a catalog tile square while the other tiles can take the room, then widens it', () => {
    const product = { id: 'p', aspect: 1, fixed: true };
    // A landscape takes the room first, up to 2:1; what is left widens the plate (round 2: its
    // picture is contained on the plate, so a wider plate crops nothing).
    const mixed = layoutRow('row', [product, { id: 'i', aspect: 1.5 }], {
      width: 900,
      size: 2,
      gap: 14,
    });
    expect(mixed.boxes[1].w / mixed.boxes[1].mh).toBeCloseTo(2, 1);
    expect(mixed.boxes[0].w).toBeGreaterThan(mixed.boxes[0].mh);
    expect(right(mixed)).toBe(900);
    // With room for the landscape alone, the plate stays square.
    const roomy = layoutRow('row', [product, { id: 'i', aspect: 1.5 }], {
      width: 700,
      size: 2,
      gap: 14,
    });
    expect(roomy.boxes[0].w).toBe(roomy.boxes[0].mh);
    expect(right(roomy)).toBe(700);
  });

  it('keeps a catalog tile square in a row that chose a shape', () => {
    const product = { id: 'p', aspect: 1, fixed: true };
    const g = layoutRow('row', [product, { ...product, id: 'q' }], {
      width: 900,
      size: 2,
      gap: 14,
      aspect: 'square',
    });
    for (const b of g.boxes) expect(b).toMatchObject({ w: 250, mh: 250 });
  });

  it('leaves a row that fills or scrolls as it was', () => {
    const g = layoutRow('row', items(12), { width: 900, size: 2, gap: 14 });
    expect(g.width).toBeGreaterThan(900);
    expect(g.boxes.every((b) => b.mh === 200)).toBe(true);
  });
});

// Round 2 (2026-11-29, the user: "other stuff should resize too to optimal layout"): a row of only
// products or only lots filled to 1.25× and stayed at the left, as its plates were kept square. A
// plate holds its picture contained, so it widens like a picture, up to 2:1, and a lone one is a
// feature card: its plate beside its words.
describe('a short row of only products or lots', () => {
  const right = (g: ReturnType<typeof layoutRow>) => Math.max(...g.boxes.map((b) => b.x + b.w));
  const plates = (n: number) =>
    Array.from({ length: n }, (_, i) => ({ id: `p${i}`, aspect: 1, fixed: true }));

  it.each([
    ['row', 2, 900],
    ['row', 3, 1100],
    ['row', 2, 700],
    ['rows2', 3, 900],
    ['grid', 3, 1100],
    ['grid', 2, 700],
  ] as const)('fills a %s of %i plates at %i px, plates no wider than 2:1', (layout, n, width) => {
    const g = layoutRow(layout, plates(n), { width, size: 2, gap: 14, caption: 52 });
    expect(g.boxes.every((b) => b.y === 0 && b.mw === undefined)).toBe(true);
    const mh = g.boxes[0].mh;
    expect(new Set(g.boxes.map((b) => b.mh))).toEqual(new Set([mh]));
    for (const b of g.boxes) {
      expect(b.w / b.mh).toBeGreaterThanOrEqual(0.99);
      expect(b.w / b.mh).toBeLessThanOrEqual(2.01);
      expect(b.h - b.mh).toBe(52);
    }
    for (let i = 1; i < n; i++)
      expect(g.boxes[i].x - (g.boxes[i - 1].x + g.boxes[i - 1].w)).toBe(14);
    expect(right(g)).toBe(width);
  });

  it('leaves the rest at the right when 2:1 plates cannot reach the edge', () => {
    // Two plates at 1100 px: 2:1 at 250 px is 500 each, 1014 of 1100.
    const g = layoutRow('row', plates(2), { width: 1100, size: 2, gap: 14 });
    expect(g.boxes.map((b) => b.w)).toEqual([500, 500]);
    expect(right(g)).toBe(1014);
  });

  it.each([
    ['row', 900],
    ['grid', 1100],
    ['row', 358],
  ] as const)('draws a lone plate in a %s at %i px as a feature card', (layout, width) => {
    const g = layoutRow(layout, plates(1), { width, size: 2, gap: 14, caption: 52 });
    const [b] = g.boxes;
    if (width * 0.6 > Math.min(width, 250)) {
      // Its plate square, its words beside it, the card across the row.
      expect(b).toMatchObject({ x: 0, y: 0, w: width });
      expect(b.mw).toBe(b.mh);
      expect(b.h).toBe(b.mh);
    } else {
      // On a phone the plate already takes most of the row: a plain tile across it.
      expect(b.mw).toBeUndefined();
      expect(b.w).toBe(width);
    }
  });
});

// Round 2 (2026-11-29, the user: "other stuff should resize too to optimal layout"): a masonry with
// fewer cards than columns left the other columns empty ("3D Printing Ideas": three notes, a
// fourth column of nothing). The cards share the row in fewer, wider columns: words reflow at the
// new width (never cropped), up to twice the column; a lone picture is a feature card. Pictures
// alone share one height, as a justified row does (its review: in equal columns a 3:4 photo was
// cropped to half of itself and its 3:2 neighbour left a hole under it), up to twice the tallest
// in its column, then widen at that height, cropped no wider than 2:1 or their own proportion.
// What is left after every cap stays at the right.
describe('a short masonry line', () => {
  const right = (g: ReturnType<typeof layoutRow>) => Math.max(...g.boxes.map((b) => b.x + b.w));
  // Masonry at size 2 and 14 px gaps: 1100 px is 4 columns of 264, 700 px is 3 of 224.
  const column = { 1100: 264, 930: 222, 700: 224 } as const;
  const portrait = { id: 'p', aspect: 0.75 };
  const landscape = { id: 'l', aspect: 1.5 };
  // A note's words: about 36000 px² of lines plus its padding, as tall as they wrap.
  const note = (id: string) => ({
    id,
    aspect: null,
    heightAt: (w: number) => Math.ceil(36000 / w) + 30,
  });

  it.each([
    [2, 1100],
    [3, 1100],
    [2, 700],
  ] as const)('fills %i pictures at %i px on one line, each whole, at one height', (n, width) => {
    const list = [portrait, landscape, { id: 's', aspect: 1 }].slice(0, n);
    const g = layoutRow('masonry', list, { width, size: 2, gap: 14 });
    const cw = column[width];
    expect(g.boxes.every((b) => b.y === 0 && b.mw === undefined)).toBe(true);
    // One height: nothing left empty under a shorter picture.
    expect(new Set(g.boxes.map((b) => b.mh)).size).toBe(1);
    g.boxes.forEach((b, i) => {
      // Whole: its box at its picture's proportion (a pixel's rounding), not cropped.
      expect(Math.abs(b.w / b.mh - list[i].aspect)).toBeLessThan(0.01);
      expect(b.w).toBeGreaterThanOrEqual(0.75 * cw);
    });
    // No taller than twice the tallest picture in its column.
    expect(g.boxes[0].mh).toBeLessThanOrEqual(2 * Math.max(...list.map((x) => cw / x.aspect)));
    for (let i = 1; i < n; i++)
      expect(g.boxes[i].x - (g.boxes[i - 1].x + g.boxes[i - 1].w)).toBe(14);
    expect(right(g)).toBe(width);
    expect(g.height).toBe(Math.max(...g.boxes.map((b) => b.h)));
  });

  it.each([
    [3, 1100],
    [3, 930],
    [2, 700],
  ] as const)('shares %i notes at %i px in equal columns, as tall as their words', (n, width) => {
    const list = Array.from({ length: n }, (_, i) => note(`n${i}`));
    const g = layoutRow('masonry', list, { width, size: 2, gap: 14 });
    const widths = g.boxes.map((b) => b.w);
    expect(Math.max(...widths) - Math.min(...widths)).toBeLessThanOrEqual(1);
    expect(right(g)).toBe(width);
    for (const b of g.boxes) {
      expect(b.y).toBe(0);
      expect(b.mh).toBe(Math.ceil(36000 / b.w) + 30);
    }
  });

  it('widens notes at most to twice the column, the rest at the right', () => {
    // Two notes at 1100 px would be 543 each: twice the 264 column is 528.
    const g = layoutRow('masonry', [note('a'), note('b')], { width: 1100, size: 2, gap: 14 });
    expect(g.boxes.map((b) => b.w)).toEqual([528, 528]);
    expect(right(g)).toBe(1070);
  });

  it('shows a portrait and a landscape whole, side by side at one height', () => {
    // At 1100 px: 1086 px of room over 0.75 + 1.5 is 483 px high, 362 and 724 px wide. Before the
    // review they were 646 × 440 (the portrait cropped to 1.47:1) and 440 × 220 (a hole under it).
    const g = layoutRow('masonry', [portrait, landscape], { width: 1100, size: 2, gap: 14 });
    expect(g.boxes.map((b) => [b.w, b.mh])).toEqual([
      [362, 483],
      [724, 483],
    ]);
  });

  it('stops at twice the tallest in its column, then widens at that height, at most 2:1', () => {
    // Two landscapes at 1100 px would fill at 362 px high; twice their 176 px in the column is
    // 352: 528 px wide each, and the 30 px left widen them alike to 543 (1.54:1, a little cropped).
    const g = layoutRow('masonry', [landscape, { id: 'l2', aspect: 1.5 }], {
      width: 1100,
      size: 2,
      gap: 14,
    });
    expect(g.boxes.map((b) => [b.w, b.mh])).toEqual([
      [543, 352],
      [543, 352],
    ]);
  });

  it('keeps a portrait beside a panorama no narrower than its column (columns, not one height)', () => {
    // One height would make the 1:2 portrait 121 px wide beside a 4:1 panorama.
    const g = layoutRow(
      'masonry',
      [
        { id: 'tall', aspect: 0.5 },
        { id: 'pano', aspect: 4 },
      ],
      {
        width: 1100,
        size: 2,
        gap: 14,
      },
    );
    expect(g.boxes[0].w).toBeGreaterThanOrEqual(264);
    expect(right(g)).toBeLessThanOrEqual(1100);
  });

  it.each([1100, 700] as const)('draws a lone picture at %i px as a feature card', (width) => {
    const g = layoutRow('masonry', [portrait], { width, size: 2, gap: 14, caption: 30 });
    const [b] = g.boxes;
    const cw = column[width];
    expect(b).toMatchObject({ x: 0, y: 0, w: width });
    expect(b.h).toBe(b.mh);
    // The picture whole at its own 3:4, grown 1.25×.
    expect(b.mw).toBe(Math.round(cw * 1.25));
    expect(Math.abs(b.mw! / b.mh - 0.75)).toBeLessThan(0.01);
  });

  it('never makes a lone note a feature card: its words would sit beside its words', () => {
    const g = layoutRow('masonry', [note('a')], { width: 1100, size: 2, gap: 14 });
    expect(g.boxes[0].mw).toBeUndefined();
    expect(g.boxes[0].w).toBe(528);
  });

  it('keeps a shape the row chose: its tiles only grow, 1.25× at most', () => {
    const g = layoutRow('masonry', items(2), { width: 1100, size: 2, gap: 14, aspect: 'square' });
    expect(g.boxes.map((b) => [b.w, b.mh])).toEqual([
      [330, 330],
      [330, 330],
    ]);
    expect(g.boxes.every((b) => b.mw === undefined)).toBe(true);
  });

  it('leaves a masonry with a card for every column as it was', () => {
    const g = layoutRow('masonry', items(4), { width: 1100, size: 2, gap: 14 });
    expect(g.boxes.map((b) => b.w)).toEqual([264, 264, 264, 264]);
    const many = layoutRow('masonry', items(9), { width: 700, size: 2, gap: 14 });
    expect(new Set(many.boxes.map((b) => b.w))).toEqual(new Set([224]));
  });

  it('widens plates last, after the pictures beside them', () => {
    const plate = { id: 'q', aspect: 1, fixed: true };
    const g = layoutRow('masonry', [plate, landscape], { width: 1100, size: 2, gap: 14 });
    // The landscape reaches 2:1 (440 × 220) first; the plate takes the rest, 1.25× high.
    expect(g.boxes[1]).toMatchObject({ w: 440, mh: 220 });
    expect(g.boxes[0].mh).toBe(330);
    expect(g.boxes[0].w).toBe(646);
    expect(right(g)).toBe(1100);
  });
});
