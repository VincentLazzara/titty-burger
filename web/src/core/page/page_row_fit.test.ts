// vitest:page_row_fit (WP-10.23, 07 §4.4; audit #26, #33, #34; F10): a collection page's rows fit
// their width. Below 520 px Bento is two columns with one hero tile; the Pile shows three cards
// at ±4° with its count on the pile and fans out on hover; Two rows and Gallery fill the row's
// width; the compact film strip ("filmstrip") has 84 px frames, numbered, under a "Roll n ·
// Collection" label.
import { describe, expect, it } from 'vitest';
import {
  FILMSTRIP,
  filmstripLabel,
  frameNumber,
  layoutRow,
  pileBadge,
  ROW_LAYOUTS,
  SCROLLING_LAYOUTS,
  STACK_VISIBLE,
  type LayoutItem,
} from './layouts';

const items = (aspects: number[]): LayoutItem[] =>
  aspects.map((aspect, i) => ({ id: `i${i}`, aspect }));
const many = (n: number, aspect = 1) => items(Array.from({ length: n }, () => aspect));

describe('bento on a narrow row', () => {
  it.each([358, 400, 519])('is two columns with one hero at %i px', (width) => {
    for (const n of [1, 2, 3, 4, 7, 10]) {
      const g = layoutRow('bento', many(n), { width, size: 2, gap: 8 });
      const [hero, ...rest] = g.boxes;
      // The hero spans the row.
      expect(hero.x).toBe(0);
      expect(hero.w).toBe(width);
      if (!rest.length) continue;
      const cell = (width - 8) / 2;
      for (const b of rest) {
        expect([0, Math.round(cell + 8)]).toContain(b.x);
        // A tile is one column wide, or the last one spans both when it is alone on its line.
        expect([Math.floor(cell), Math.ceil(cell), width]).toContain(b.w);
        expect(b.x + b.w).toBeLessThanOrEqual(width);
      }
      // Only the hero is that large; everything else is a cell high.
      expect(rest.every((b) => b.h < hero.h)).toBe(true);
    }
  });

  it('keeps its mosaic from 520 px', () => {
    const g = layoutRow('bento', many(12), { width: 520, size: 2, gap: 8 });
    expect(g.boxes.some((b) => b.w === 520)).toBe(false);
  });
});

describe('the pile', () => {
  it('shows three cards at ±4°, the top one upright, the rest under them', () => {
    const g = layoutRow('stack', many(8), { width: 900, size: 2 });
    const shown = g.boxes.filter((b) => !b.hidden);
    expect(STACK_VISIBLE).toBe(3);
    expect(shown).toHaveLength(3);
    expect(shown.map((b) => b.r)).toEqual([0, -4, 4]);
    expect(shown.map((b) => b.z)).toEqual([3, 2, 1]);
    // A tidy pile: the cards lie on one another, a few px apart.
    for (const b of shown.slice(1)) {
      expect(Math.abs(b.x - shown[0].x)).toBeLessThanOrEqual(12);
      expect(Math.abs(b.y - shown[0].y)).toBeLessThanOrEqual(12);
    }
    for (const b of g.boxes.filter((x) => x.hidden)) expect(b.z).toBe(0);
    expect(g.width).toBeLessThan(shown[0].w + 24);
  });

  it('puts its count on the pile, and after the fan when it fans out', () => {
    const g = layoutRow('stack', many(8), { width: 900, size: 2 });
    const top = g.boxes[0];
    const closed = pileBadge(g.boxes, 900, false);
    // On the pile: inside the top card's bottom-right corner.
    expect(closed.x).toBeGreaterThan(top.x + top.w / 2);
    expect(closed.x).toBeLessThanOrEqual(top.x + top.w);
    expect(closed.y).toBeGreaterThan(top.y + top.h / 2);
    expect(closed.y).toBeLessThanOrEqual(top.y + top.h);
    expect(closed.beside).toBe(false);
    // Fanned (the cards side by side), it follows the last card when there is room.
    const fan = g.boxes.map((b, i) => (b.hidden ? b : { ...b, x: i * (b.w + 14), y: 0, r: 0 }));
    const open = pileBadge(fan, 900, true);
    const end = Math.max(...fan.filter((b) => !b.hidden).map((b) => b.x + b.w));
    expect(open.x).toBeGreaterThanOrEqual(end);
    expect(open.beside).toBe(true);
  });

  it('holds one card upright', () => {
    const g = layoutRow('stack', many(1), { width: 600, size: 2 });
    expect(g.boxes[0]).toMatchObject({ x: 0, y: 0, r: 0, z: 1 });
  });
});

describe('rows that fill their width', () => {
  it('justifies a gallery across the row, to the pixel', () => {
    for (const width of [700, 917, 1043]) {
      const g = layoutRow('grid', many(9), { width, size: 2, gap: 14 });
      const first = g.boxes.filter((b) => b.y === 0);
      const last = first[first.length - 1];
      expect(last.x + last.w).toBe(width);
      expect(first[0].x).toBe(0);
    }
  });

  it('grows Two rows to the width when the items do not fill it', () => {
    const g = layoutRow('rows2', many(3, 1.5), { width: 900, size: 2, gap: 14 });
    expect(g.scrolls).toBe(true);
    const right = Math.max(...g.boxes.map((b) => b.x + b.w));
    expect(Math.abs(right - 900)).toBeLessThanOrEqual(1);
    // Proportions stay.
    for (const b of g.boxes) expect(Math.abs(b.w / b.mh - 1.5)).toBeLessThan(0.02);
  });

  // A lone tile no longer stops at 1.25× at the left (2026-11-29, the user: "other stuff should
  // resize too to optimal layout"): it is a feature card, its picture whole beside its words
  // (vitest:page_items).
  it('makes a lone Two rows tile a feature card across the row, its picture never past 1.25×', () => {
    const g = layoutRow('rows2', many(1), { width: 900, size: 2, gap: 14 });
    expect(g.boxes[0]).toMatchObject({ x: 0, w: 900, mh: 195, mw: 195 });
  });

  it('keeps an overflowing Two rows scrolling at its own height', () => {
    const g = layoutRow('rows2', many(30, 1.5), { width: 900, size: 2, gap: 14 });
    expect(g.width).toBeGreaterThan(900);
    expect(g.boxes[0].mh).toBe(156);
  });
});

describe('the compact film strip', () => {
  it('is a scrolling row of 84 px frames', () => {
    expect(ROW_LAYOUTS).toContain('filmstrip');
    expect(SCROLLING_LAYOUTS.has('filmstrip')).toBe(true);
    const g = layoutRow('filmstrip', many(6, 0.7), { width: 400, size: 4, caption: 40 });
    expect(FILMSTRIP.frame).toBe(84);
    for (const b of g.boxes) {
      expect(b.mh).toBe(84);
      expect(b.h).toBe(84);
      expect(b.w).toBe(FILMSTRIP.frameWidth);
    }
    expect(g.boxes[1].x - (g.boxes[0].x + g.boxes[0].w)).toBe(FILMSTRIP.gap);
    expect(g.width).toBeGreaterThan(400);
  });

  it('numbers its frames and names its roll', () => {
    expect([0, 8, 35].map(frameNumber)).toEqual(['01', '09', '36']);
    expect(filmstripLabel(3, 'Lisbon trip')).toBe('Roll 3 · Lisbon trip');
  });
});
