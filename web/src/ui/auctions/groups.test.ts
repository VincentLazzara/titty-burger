// vitest:auction_groups (WP-10.37, feedback B1: "make it priority by default that should not
// change"): Auctions has one order, by priority. Tiers S, A, B and C in their order, each with the
// saved lots and catalog lots it ranks; then the open lots not ranked, ending soon (within a day)
// before later, each by end time; then the unranked ended lots. A ranked lot stays in its tier
// when it ends.
import type { Row } from '@saver/extension/sync/merge';
import { describe, expect, it } from 'vitest';
import { auctionGroups } from './groups';
import type { Lot } from './lots';

const NOW = Date.UTC(2026, 10, 8, 12);
const H = 3_600_000;

const lot = (id: string, endsIn: number | null, over = false): Lot => ({
  item: { id, type: 'auction' } as Row,
  values: null,
  endsAt: endsIn === null ? null : NOW + endsIn,
  asOf: NOW,
  over,
});
const entry = (item: string, tier: string, key: string, fields: Partial<Row> = {}) =>
  ({
    id: `e-${item}`,
    item_id: item,
    target_kind: 'item',
    tier,
    sort_key: key,
    deleted_at: null,
    ...fields,
  }) as Row;

describe('auction groups', () => {
  const lots = [
    lot('soon1', 2 * H),
    lot('soon2', 20 * H),
    lot('later', 50 * H),
    lot('none', null),
    lot('ended', -H, true),
    lot('rankedEnded', -2 * H, true),
    lot('rankedSoon', H),
  ];
  const entries = [
    entry('rankedSoon', 'A', 'b'),
    entry('rankedEnded', 'A', 'a'),
    entry('later', 'S', 'a'),
    entry('gone', 'S', 'b'),
    { ...entry('cat', 'B', 'a'), target_kind: 'catalog_lot', item_id: null, lot_id: 'L1' } as Row,
    entry('soon2', 'C', 'a', { deleted_at: '2026-11-01T00:00:00Z' }),
  ];

  it('puts the tiers first, then the open lots not ranked by when they end, then the ended', () => {
    const g = auctionGroups(lots, entries, new Set(['L1']), NOW);
    expect(g.tiers.map(([tier, list]) => [tier, list.map((e) => e.id)])).toEqual([
      ['S', ['e-later']],
      ['A', ['e-rankedEnded', 'e-rankedSoon']],
      ['B', ['e-cat']],
    ]);
    expect(g.soon.map((l) => l.item.id)).toEqual(['soon1', 'soon2']);
    expect(g.later.map((l) => l.item.id)).toEqual(['none']);
    expect(g.ended.map((l) => l.item.id)).toEqual(['ended']);
    expect(g.ranked).toBe(true);
  });

  it('shows every open lot as not ranked when nothing is ranked', () => {
    const g = auctionGroups(lots, [], new Set(), NOW);
    expect(g.tiers).toEqual([]);
    expect(g.ranked).toBe(false);
    expect(g.soon.map((l) => l.item.id)).toEqual(['rankedSoon', 'soon1', 'soon2']);
    expect(g.later.map((l) => l.item.id)).toEqual(['later', 'none']);
    expect(g.ended.map((l) => l.item.id)).toEqual(['ended', 'rankedEnded']);
  });
});
