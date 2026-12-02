// vitest:grid_layout (WP-10.23, 07 §4.4, R-15, R-16): Grid lays square plates at about the card
// size, with the name line under each when names show and the gap between them; the size stays
// within 140–560 px and an older density step converts to its size.
import { describe, expect, it } from 'vitest';
import { gridLayout } from '@/ui/library/layout';
import {
  clampSize,
  DEFAULT_DISPLAY,
  LAYOUT_GAPS,
  layoutPatch,
  normalizeDisplay,
} from '@/ui/display/settings';

describe('the grid', () => {
  it('lays square plates near the size, the gap between them', () => {
    const g = gridLayout(10, { width: 1180, size: 260, gap: 20, nameLine: 0 });
    expect(g.columns).toBe(4);
    for (const p of g.placed) expect(p.h).toBe(p.w);
    expect(g.cell).toBe(g.placed[0].w);
    expect(g.placed[1].x - (g.placed[0].x + g.placed[0].w)).toBe(20);
    expect(g.placed[4].y - (g.placed[0].y + g.placed[0].h)).toBe(20);
    // Close to the size asked for.
    expect(Math.abs(g.cell - 260)).toBeLessThan(60);
    // Fills the width: the last column ends within a few px of it.
    const right = g.placed[3].x + g.placed[3].w;
    expect(1180 - right).toBeLessThan(4);
  });

  it('keeps room for the name line when names show', () => {
    const plain = gridLayout(4, { width: 1180, size: 260, gap: 20, nameLine: 0 });
    const named = gridLayout(4, { width: 1180, size: 260, gap: 20, nameLine: 26 });
    expect(named.cell).toBe(plain.cell);
    expect(named.placed[0].h).toBe(plain.placed[0].h + 26);
  });

  it('keeps a name line only on the lines that have a name to show (QA)', () => {
    // Products and placards carry their words inside the card; a line of them keeps the gap.
    const g = gridLayout(8, {
      width: 1180,
      size: 260,
      gap: 20,
      nameLine: 26,
      named: (i) => i >= 4,
    });
    expect(g.placed[0].h).toBe(g.cell);
    expect(g.placed[4].y - (g.placed[0].y + g.placed[0].h)).toBe(20);
    expect(g.placed[4].h).toBe(g.cell + 26);
  });

  it('changes its columns with the size', () => {
    const at = (size: number) => gridLayout(1, { width: 1180, size, gap: 20, nameLine: 0 }).columns;
    expect(at(140)).toBeGreaterThan(at(260));
    expect(at(560)).toBe(2);
  });
});

describe('display settings', () => {
  it('start with the defaults of R-15 and R-16', () => {
    expect(DEFAULT_DISPLAY).toMatchObject({ layout: 'masonry', size: 260, gap: 22, dates: true });
    expect(LAYOUT_GAPS).toMatchObject({ grid: 20, masonry: 22, justified: 10 });
  });

  it('keep the size within 140–560 and convert density steps', () => {
    expect(clampSize(20)).toBe(140);
    expect(clampSize(9000)).toBe(560);
    expect([0, 1, 2, 3, 4].map((density) => normalizeDisplay({ density }).size)).toEqual([
      180, 240, 300, 400, 520,
    ]);
    expect(normalizeDisplay({ size: 300.4 }).size).toBe(300);
    expect(normalizeDisplay({ gap: 99 }).gap).toBe(40);
  });

  it('read a stored timeline as masonry', () => {
    expect(normalizeDisplay({ layout: 'timeline' }).layout).toBe('masonry');
    expect(normalizeDisplay({ layout: 'justified' }).layout).toBe('justified');
    expect(normalizeDisplay({ layout: 'bogus' }).layout).toBe('masonry');
  });

  it("take the new layout's gap unless the gap was set by hand", () => {
    expect(layoutPatch({ ...DEFAULT_DISPLAY }, 'justified')).toEqual({
      layout: 'justified',
      gap: 10,
    });
    expect(layoutPatch({ ...DEFAULT_DISPLAY, gap: 30 }, 'grid')).toEqual({ layout: 'grid' });
  });
});
