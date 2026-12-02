// @vitest-environment jsdom
// vitest:children_bento (2026-11-29, the user: "subcollections should not scroll. should be bento
// layout, resize to fit. other stuff should resize too to optimal layout"): a parent page's
// subcollections are a bento, never a sideways scroller. The strip tells tree.css its count (a
// template for one to six, then four columns under a 2×2 hero with the last row closed), the
// cards stay in the sidebar's order (their tab order is their visual order: no dense packing),
// every wide template tiles its grid with no hole, and the twelve-track rule for seven and more
// leaves no part-empty row at any count. Geometry in a browser is e2e:web_subcollection_bento.
import { cleanup, render } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Row } from '@saver/extension/sync/merge';
import { bandSlots } from '@/core/page/layouts';
import { buildPage } from '@/core/page/model';
import { pageBlockId } from '@/core/page/ids';
import { treeLibrary } from '@/test/tree';
import { fakeApp, Shell } from '@/ui/home/test_shell';
import { PageContext, type PageContextValue } from './context';
import { bentoCount, ChildrenStrip } from './Nested';

vi.mock('@/data/live', () => ({
  useLive: (_q: unknown, _d: unknown, initial: unknown) => initial,
}));
vi.mock('@/data/page_styles', () => ({ usePageStyles: () => new Map() }));

beforeEach(() => {
  class Observer {
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  vi.stubGlobal('ResizeObserver', Observer);
  vi.stubGlobal('IntersectionObserver', Observer);
  vi.stubGlobal(
    'matchMedia',
    vi.fn(() => ({ matches: false, addEventListener() {}, removeEventListener() {} })),
  );
  window.matchMedia = globalThis.matchMedia;
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const ROOMS = ['Bathroom', 'Wall Decor', 'Organization', 'Kitchen', 'Bedroom', 'Office', 'Hall'];

function strip(n: number, names = ROOMS) {
  const kids = Array.from({ length: n }, (_, i) => names[i] ?? `Room ${i + 1}`);
  const lib = treeLibrary({
    collections: [['Apartment', null], ...kids.map((k) => [k, 'Apartment'] as [string, string])],
    items: [],
  });
  const apt = lib.refs.id('Apartment');
  const pg = buildPage({
    collectionId: apt,
    blocks: [
      {
        id: pageBlockId(apt),
        collection_id: apt,
        kind: 'page',
        parent_id: null,
        sort_key: 'a',
        block_props: {},
        deleted_at: null,
      } as Row,
    ],
    places: [],
    members: [],
  });
  const ctx = { collectionId: apt, page: pg, style: pg.style } as unknown as PageContextValue;
  const base = fakeApp(lib.index);
  render(
    <Shell app={{ ...base, cache: { url: () => new Promise(() => {}) } } as unknown as typeof base}>
      <PageContext.Provider value={ctx}>
        <ChildrenStrip />
      </PageContext.Provider>
    </Shell>,
  );
  return { lib, kids };
}

describe('the subcollections bento', () => {
  it.each([1, 2, 3, 4, 5, 6, 7, 8, 9, 10])(
    'tells the stylesheet its count with %i subcollections, the cards in the sidebar’s order',
    (n) => {
      const { lib, kids } = strip(n);
      const bento = document.querySelector<HTMLElement>(
        '[data-children-strip] .page-children-bento',
      )!;
      expect(bento).not.toBeNull();
      expect(bento.dataset.count).toBe(n <= 6 ? String(n) : 'many');
      expect(bento.dataset.rem).toBe(n > 6 ? String((n - 5) % 4) : undefined);
      expect(bento.hasAttribute('data-odd')).toBe(n % 2 === 1);
      expect(
        [...bento.querySelectorAll('[data-collection-card]')].map((a) =>
          a.getAttribute('data-collection-card'),
        ),
      ).toEqual(kids.map((k) => lib.refs.id(k)));
      // No scroller: the old track is gone.
      expect(document.querySelector('.page-children-track')).toBeNull();
    },
  );

  it('marks an odd count, so the narrow bento’s first card spans both columns', () => {
    expect(bentoCount(3)).toEqual({ 'data-count': '3', 'data-rem': undefined, 'data-odd': '' });
  });
});

/** tree.css without comments. */
const css = readFileSync(join(import.meta.dirname, '../../styles/tree.css'), 'utf8').replace(
  /\/\*[\s\S]*?\*\//g,
  '',
);

/** The `grid-template` areas of the bento's wide template for `count`, as drawn rows. */
function template(count: string): string[] {
  const at = css.indexOf(`.page-children-bento[data-count='${count}'] {`);
  expect(at, count).toBeGreaterThan(0);
  const body = css.slice(at, css.indexOf('}', at));
  // The areas form of grid-template takes no repeat(): the browser drops the whole declaration.
  expect(body, count).not.toMatch(/repeat\(/);
  return [...body.matchAll(/'([a-f ]+)'/g)].map((m) => m[1].replace(/\s+/g, ''));
}

describe('the wide templates', () => {
  it.each([1, 2, 3, 4, 5, 6])('tile their grid with no hole for %i cards', (n) => {
    const rows = template(String(n));
    // One letter per card, a..; bandSlots throws if a card's cells are not a rectangle.
    const slots = bandSlots(rows.join('/'));
    expect(slots).toHaveLength(n);
    const cells = rows.join('');
    expect(new Set(cells)).toEqual(new Set('abcdef'.slice(0, n)));
    // Every row as wide as the first: no row is part empty.
    expect(new Set(rows.map((r) => r.length)).size).toBe(1);
  });

  it('give each of the first six cards its area, and nothing scrolls sideways', () => {
    for (const [i, area] of [...'abcdef'].entries())
      expect(css).toMatch(
        new RegExp(
          `:not\\(\\[data-count='many'\\]\\) > :nth-child\\(${i + 1}\\) \\{\\s*grid-area: ${area};`,
        ),
      );
    const bento = css.slice(css.indexOf('.page-children:not(.is-folders)'));
    expect(bento).not.toMatch(/overflow-x:\s*(auto|scroll)/);
    expect(bento).not.toMatch(/grid-auto-flow:\s*dense/);
  });
});

/**
 * Where the browser's sparse row-major auto-placement puts cards of these column spans (the
 * first two rows tall) on `tracks` tracks: each row's filled tracks.
 */
function place(spans: number[], tracks: number, heroRows = 2): number[] {
  const rows: number[] = [];
  const taken = new Set<string>();
  let row = 0;
  let col = 0;
  spans.forEach((span, i) => {
    const tall = i === 0 ? heroRows : 1;
    for (;;) {
      if (col + span > tracks) {
        row++;
        col = 0;
        continue;
      }
      const free = Array.from({ length: span * tall }, (_, k) => [
        row + Math.floor(k / span),
        col + (k % span),
      ]).every(([r, c]) => !taken.has(`${r}:${c}`));
      if (free) break;
      col++;
    }
    for (let r = row; r < row + tall; r++)
      for (let c = col; c < col + span; c++) {
        taken.add(`${r}:${c}`);
        rows[r] = (rows[r] ?? 0) + 1;
      }
    col += span;
  });
  return rows;
}

/** The column spans tree.css gives seven or more cards on its twelve tracks. */
function manySpans(n: number): number[] {
  const rem = Number(bentoCount(n)['data-rem']);
  return Array.from({ length: n }, (_, i) => {
    const fromEnd = n - i;
    if (i === 0) return 6;
    if (rem === 2 && fromEnd <= 2) return 6;
    if (rem === 1 && fromEnd <= 2) return 6;
    if ((rem === 3 && fromEnd <= 3) || (rem === 1 && fromEnd <= 5)) return 4;
    return 3;
  });
}

describe('seven and more', () => {
  it.each(Array.from({ length: 18 }, (_, i) => i + 7))(
    'close every row on twelve tracks with %i cards',
    (n) => {
      const rows = place(manySpans(n), 12);
      expect(rows.every((r) => r === 12)).toBe(true);
    },
  );

  it('match the stylesheet’s spans', () => {
    expect(css).toMatch(/\[data-count='many'\] > \* \{\s*grid-column: span 3;/);
    expect(css).toMatch(
      /\[data-count='many'\] > :first-child \{\s*grid-column: span 6;\s*grid-row: span 2;/,
    );
    expect(css).toMatch(/\[data-rem='2'\] > :nth-last-child\(-n \+ 2\) \{\s*grid-column: span 6;/);
    expect(css).toMatch(
      /\[data-rem='3'\] > :nth-last-child\(-n \+ 3\),\s*\.page-children-bento\[data-rem='1'\] > :nth-last-child\(-n \+ 5\) \{\s*grid-column: span 4;/,
    );
    expect(css).toMatch(/\[data-rem='1'\] > :nth-last-child\(-n \+ 2\) \{\s*grid-column: span 6;/);
  });
});
