// WP-10.29 (audit #35): the page head counts the tab on show, not the whole page.
import { describe, expect, it } from 'vitest';
import type { Row } from '@saver/extension/sync/merge';
import { tabStats } from './PageHeader';

const m = (id: string) => ({ id }) as unknown as Row;

describe('tabStats', () => {
  const page = {
    tabs: [{ id: 'tab1' }],
    rows: new Map([
      ['r1', [m('a'), m('b')]],
      ['r2', [m('c')]],
    ]),
    rest: [m('d')],
    rowOf: new Map<string, string | null>([
      ['a', 'r1'],
      ['b', 'r1'],
      ['c', 'r2'],
      ['d', null],
    ]),
  } as unknown as Parameters<typeof tabStats>[0];

  it('counts the rows of the tab on show and Everything else under them', () => {
    expect(tabStats(page, [{ id: 'r1', kind: 'row' }])).toEqual({ items: 3, rows: 1 });
    expect(
      tabStats(page, [
        { id: 'r2', kind: 'row' },
        { id: 't', kind: 'text' },
      ]),
    ).toEqual({
      items: 2,
      rows: 1,
    });
    expect(tabStats(page, [])).toEqual({ items: 1, rows: 0 });
  });

  it('counts Everything else only on the tab that shows the cards (2026-11-29)', () => {
    expect(tabStats(page, [{ id: 'r1', kind: 'row' }], { rest: false })).toEqual({
      items: 2,
      rows: 1,
    });
    // A To Do tab with text only: nothing of the collection's cards is on it.
    expect(tabStats(page, [{ id: 't', kind: 'text' }], { rest: false })).toEqual({
      items: 0,
      rows: 0,
    });
  });

  it('counts the whole page when it has no tabs', () => {
    expect(tabStats({ ...page, tabs: [] }, [{ id: 'r1', kind: 'row' }])).toEqual({
      items: 4,
      rows: 2,
    });
  });
});
