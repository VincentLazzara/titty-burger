// @vitest-environment jsdom
// vitest:strip_counts (WP-10.31, ADR-0018 §8, feedback N2 "Bathroom 0 ITEMS"): each card on Home's
// collection strip says the sidebar's count (`collectionCount`: own and every descendant's items,
// each once). Since 2026-11-17 the strip holds top-level collections only, in at most two rows
// that wrap instead of scrolling sideways; the last cell is All collections when more don't fit.
import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { sidebarCounts } from '@/ui/library/counts';
import { treeLibrary } from '@/test/tree';
import { CARD, CollectionStrip, stripColumns, stripFit } from './CollectionStrip';
import { cal, fakeApp, looksOf, Shell } from './test_shell';

vi.mock('@/data/live', () => ({
  useLive: (_q: unknown, _d: unknown, initial: unknown) => initial,
}));

const NO_STYLES = new Map();
vi.mock('@/data/page_styles', () => ({ usePageStyles: () => NO_STYLES }));

afterEach(cleanup);

describe('Home strip counts', () => {
  it('match the sidebar at every depth', () => {
    const { index, refs } = treeLibrary({
      collections: [
        ['Apartment', null],
        ['Bathroom', 'Apartment'],
        ['Vanity', 'Bathroom'],
        ['Drawer', 'Vanity'],
      ],
      items: [
        ['towel', ['Bathroom']],
        ['tap', ['Vanity']],
        ['knob', ['Drawer']],
        ['both', ['Drawer', 'Bathroom']],
      ],
    });
    render(
      <Shell app={fakeApp(index)} looks={looksOf(index)}>
        <CollectionStrip />
      </Shell>,
    );
    const counts = sidebarCounts(index, Date.now(), cal).collections;
    const want = { Apartment: 4, Bathroom: 4, Vanity: 3, Drawer: 2 };
    for (const [name, n] of Object.entries(want)) expect(counts.get(refs.id(name))).toBe(n);
    // Only the top-level collection has a card; it counts its descendants' items.
    expect(screen.getByRole('link', { name: /^Apartment\b/ }).textContent).toContain('4 item');
    for (const name of ['Bathroom', 'Vanity', 'Drawer'])
      expect(screen.queryByRole('link', { name: new RegExp(`^${name}\\b`) })).toBeNull();
  });
});

describe('Home strip layout', () => {
  it('fits columns of cards to the width', () => {
    expect(stripColumns(1100)).toBe(4);
    expect(stripColumns(CARD.width)).toBe(1);
    expect(stripColumns(100)).toBe(1);
    expect(stripColumns(358)).toBe(2); // a phone: narrow cards
  });

  it('keeps two rows, ending in All collections when more do not fit', () => {
    const six = [1, 2, 3, 4, 5, 6];
    expect(stripFit(six, 4)).toEqual(six); // 6 + All = 7 of 8 cells
    expect(stripFit(six, 3)).toEqual([1, 2, 3, 4, 5]); // 5 + All = 6 cells
    expect(stripFit([1, 2, 3, 4, 5, 6, 7], 4)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(stripFit([1, 2, 3, 4, 5, 6, 7, 8], 4)).toHaveLength(7);
  });
});

describe('Home strip measuring', () => {
  it('measures the grid when the first collection arrives after Home was drawn', () => {
    const width = vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(358);
    try {
      const empty = treeLibrary({ collections: [], items: [] });
      const { rerender } = render(
        <Shell app={fakeApp(empty.index)} looks={looksOf(empty.index)}>
          <CollectionStrip />
        </Shell>,
      );
      expect(document.querySelector('[data-strip-cols]')).toBeNull();
      const one = treeLibrary({ collections: [['Apartment', null]], items: [] });
      rerender(
        <Shell app={fakeApp(one.index)} looks={looksOf(one.index)}>
          <CollectionStrip />
        </Shell>,
      );
      // A phone's width: two columns, not the default four.
      expect(document.querySelector('[data-strip-cols]')!.getAttribute('data-strip-cols')).toBe(
        '2',
      );
    } finally {
      width.mockRestore();
    }
  });
});
