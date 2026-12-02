// vitest:drag_order (WP-10.15): what a container shows while items are dragged (the moving items
// leave their places and wait at the drop index of the container under the pointer), and where a
// pointer over the cells puts them, without flipping back and forth over a wide neighbor.
import { describe, expect, it } from 'vitest';
import { dropTarget, keptLock, liveOrder, targetIndex, type CellRect } from './order';

const ids = (list: { id: string }[]) => list.map((x) => x.id);
const rows = (...names: string[]) => names.map((id) => ({ id }));
const lookup = new Map(rows('a', 'b', 'c', 'd', 'x', 'y').map((r) => [r.id, r]));

describe('liveOrder', () => {
  it('shows the container as it is without a drag', () => {
    expect(ids(liveOrder(rows('a', 'b', 'c'), 'r1', null, lookup))).toEqual(['a', 'b', 'c']);
  });

  it('takes the moving items out of their source and puts them at the target index', () => {
    const preview = { ids: ['x', 'y'], container: 'r1', index: 1 };
    expect(ids(liveOrder(rows('a', 'x', 'b', 'y'), 'r1', preview, lookup))).toEqual([
      'a',
      'x',
      'y',
      'b',
    ]);
    expect(ids(liveOrder(rows('c', 'x', 'd'), 'r2', preview, lookup))).toEqual(['c', 'd']);
  });

  it('clamps the index, and keeps items in place over a zone that is not a container', () => {
    expect(
      ids(liveOrder(rows('a', 'b'), 'r1', { ids: ['x'], container: 'r1', index: 9 }, lookup)),
    ).toEqual(['a', 'b', 'x']);
    expect(
      ids(liveOrder(rows('a', 'x'), 'r1', { ids: ['x'], container: '', index: 0 }, lookup)),
    ).toEqual(['a', 'x']);
  });
});

/** Cells on one line, 100 px wide with 10 px gaps, in display order. */
const line = (...names: string[]): CellRect[] =>
  names.map((id, i) => ({
    id,
    index: i,
    left: i * 110,
    right: i * 110 + 100,
    top: 0,
    bottom: 100,
  }));

describe('dropTarget', () => {
  it('enters a container before or after the cell under the pointer', () => {
    const cells = line('a', 'b', 'c');
    expect(dropTarget(cells, { x: 120, y: 50 }, new Set(['x']), -1, null)).toEqual({
      anchor: 'b',
      after: false,
      hit: 'b',
    });
    expect(dropTarget(cells, { x: 190, y: 50 }, new Set(['x']), -1, null)).toEqual({
      anchor: 'b',
      after: true,
      hit: 'b',
    });
  });

  it('moves the placeholder past the cell it crosses, in the direction it went', () => {
    // a [x] b c: the pointer over c puts x after c; over a puts it before a.
    const cells = line('a', 'x', 'b', 'c');
    expect(dropTarget(cells, { x: 350, y: 50 }, new Set(['x']), 1, null)).toEqual({
      anchor: 'c',
      after: true,
      hit: 'c',
    });
    expect(dropTarget(cells, { x: 20, y: 50 }, new Set(['x']), 1, null)).toEqual({
      anchor: 'a',
      after: false,
      hit: 'a',
    });
  });

  it('does nothing over the placeholder or over the cell it just crossed', () => {
    const cells = line('a', 'x', 'b');
    expect(dropTarget(cells, { x: 150, y: 50 }, new Set(['x']), 1, null)).toBeNull();
    expect(dropTarget(cells, { x: 250, y: 50 }, new Set(['x']), 1, 'b')).toBeNull();
  });

  it('goes to the end past the last cell and to the start of an empty container', () => {
    expect(dropTarget(line('a', 'b'), { x: 400, y: 50 }, new Set(['x']), -1, null)).toEqual({
      anchor: 'b',
      after: true,
      hit: null,
    });
    expect(dropTarget([], { x: 10, y: 10 }, new Set(['x']), -1, null)).toEqual({
      anchor: null,
      after: false,
      hit: null,
    });
  });

  it('reads a list of wide rows by height', () => {
    const list: CellRect[] = ['a', 'b'].map((id, i) => ({
      id,
      index: i,
      left: 0,
      right: 800,
      top: i * 70,
      bottom: i * 70 + 60,
    }));
    expect(dropTarget(list, { x: 700, y: 20 }, new Set(['x']), -1, null)?.after).toBe(false);
    expect(dropTarget(list, { x: 10, y: 50 }, new Set(['x']), -1, null)?.after).toBe(true);
  });
});

// Integration check 2026-11-29 (e2e:web_collection_page, measured in Firefox): the tiles (300 px)
// dragged left across the tram (311 px), in a row of the two. At each pointer position the page's
// step runs twice, as in the browser: once on the row as it was, once on the row laid out again
// from the new preview. The pointer 3 px past the tram put the placeholder in front of it, and
// the 300 px placeholder brought the tram's edge to 1 px right of the pointer: released on that
// edge, the lock let the tram be hit again from the other side, and the placeholder went back
// behind it to stay there while the pointer crossed the whole tram.
describe('a drag across a card of another width', () => {
  const WIDTH: Record<string, number> = { tram: 311, x: 300 };
  const layout = (order: string[]): CellRect[] => {
    let left = 278;
    return order.map((id, index) => {
      const cell = { id, index, left, right: left + WIDTH[id], top: 400, bottom: 600 };
      left += WIDTH[id] + 14;
      return cell;
    });
  };

  it('puts the dragged card before the card it crossed, and keeps it there', () => {
    const moving = new Set(['x']);
    const base = ['tram'];
    const all = new Map(rows('tram', 'x').map((r) => [r.id, r]));
    let index = 1;
    let lock: string | null = null;
    let cells = layout(['tram', 'x']);
    const step = (p: { x: number; y: number }) => {
      lock = keptLock(cells, p, lock);
      const target = dropTarget(cells, p, moving, index, lock);
      if (!target) return;
      if (target.hit) lock = target.hit;
      index = targetIndex(base, target);
    };
    for (let x = 753; x >= 321; x -= 18) {
      const p = { x, y: 500 };
      step(p);
      const preview = { ids: ['x'], container: 'row', index };
      cells = layout(ids(liveOrder(rows('tram'), 'row', preview, all)));
      step(p);
      // Once in front of the tram, it never goes back behind it.
      if (x <= 591) expect(index).toBe(0);
    }
    expect(index).toBe(0);
  });

  it('keeps the lock within the hit test’s slop, and lets go past it', () => {
    const cells = layout(['x', 'tram']);
    // The tram is at 592 to 903 here.
    expect(keptLock(cells, { x: 591, y: 500 }, 'tram')).toBe('tram');
    expect(keptLock(cells, { x: 580, y: 500 }, 'tram')).toBeNull();
    expect(keptLock(cells, { x: 700, y: 500 }, null)).toBeNull();
    expect(keptLock(cells, { x: 700, y: 500 }, 'gone')).toBeNull();
  });
});
