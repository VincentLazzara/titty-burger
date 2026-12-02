// vitest:home_feed (WP-10.21, R-02, R-03, R-04, R-09, R-12): Home's "Not in a collection" set is
// the Inbox scope and "Everything" the All scope; Favorites combines with one type; chips show
// only the types the set has; the Random sort is stable for a seed; pins show on plain Home only;
// a collection counts its own and its subcollections' items once.
import type { Row } from '@saver/extension/sync/merge';
import { uuid7 } from '@saver/extension/sync/hlc';
import { describe, expect, it } from 'vitest';
import { LibraryIndex } from '@/core/scope';
import { parseRoute } from '@/ui/route';
import { collectionCount, sidebarCounts } from '@/ui/library/counts';
import { HOME_TYPES, filterHome, homeChips, homeSetCounts, orderItems, showPins } from './feed';

const cal = { timeZone: 'UTC', firstWeekday: 1 };
const NOW = Date.parse('2026-11-08T12:00:00Z');

function library() {
  const k = (name: string, parent: string | null = null) => ({
    id: uuid7(),
    name,
    parent_id: parent,
    sort_key: name,
    deleted_at: null,
  });
  const lisbon = k('Lisbon trip');
  const home = k('Home');
  const kitchen = k('Kitchen', home.id);
  let n = 0;
  const item = (type: string, extra: Record<string, unknown> = {}) => ({
    id: uuid7(),
    type,
    title: `${type} ${++n}`,
    created_at: new Date(NOW - n * 3_600_000).toISOString(),
    updated_at: new Date(NOW - (20 - n) * 3_600_000).toISOString(),
    deleted_at: null,
    ...extra,
  });
  const tile = item('image', { favorite: true });
  const lamp = item('product');
  const lot = item('auction');
  const note = item('note');
  const quote = item('text');
  const link = item('bookmark', { favorite: true });
  const pan = item('image');
  const archived = item('image', { archived: true });
  const trashed = item('file', { deleted_at: '2026-11-01T00:00:00Z' });
  const items = [tile, lamp, lot, note, quote, link, pan, archived, trashed];
  const member = (it: { id: string }, c: { id: string }) => ({
    id: uuid7(),
    item_id: it.id,
    collection_id: c.id,
    deleted_at: null,
  });
  const index = new LibraryIndex({
    items: items as Row[],
    collections: [lisbon, home, kitchen] as Row[],
    item_collections: [
      member(tile, lisbon),
      member(lamp, home),
      member(pan, kitchen),
      // In both Home and its subcollection: counted once for Home.
      member(lamp, kitchen),
    ] as Row[],
    item_tags: [],
    reading_content: [],
  });
  return {
    index,
    ids: { tile, lamp, lot, note, quote, link, pan, archived },
    lisbon,
    home,
    kitchen,
  };
}

const ids = (rows: Row[]) => rows.map((r) => r.id);

describe('home feed', () => {
  it('shows the Inbox scope as "Not in a collection" and the All scope as Everything', () => {
    const { index, ids: i } = library();
    const unsorted = index.query({ kind: 'inbox' }, {}, NOW, cal);
    expect(ids(unsorted).sort()).toEqual([i.lot.id, i.note.id, i.quote.id, i.link.id].sort());
    const counts = homeSetCounts(index, NOW, cal);
    expect(counts).toEqual({
      unsorted: unsorted.length,
      all: index.query({ kind: 'all' }, {}, NOW, cal).length,
    });
    expect(counts.all).toBe(8);
  });

  it('combines Favorites with one type', () => {
    const { index, ids: i } = library();
    const all = index.query({ kind: 'all' }, {}, NOW, cal);
    expect(ids(filterHome(all, ['favorites'], index)).sort()).toEqual(
      [i.tile.id, i.link.id].sort(),
    );
    expect(ids(filterHome(all, ['favorites', 'images'], index))).toEqual([i.tile.id]);
    expect(ids(filterHome(all, ['links'], index))).toEqual([i.link.id]);
    expect(ids(filterHome(all, ['items'], index))).toEqual([i.lamp.id]);
    expect(ids(filterHome(all, ['lots'], index))).toEqual([i.lot.id]);
    expect(ids(filterHome(all, ['quickNotes'], index)).sort()).toEqual(
      [i.note.id, i.quote.id].sort(),
    );
    expect(filterHome(all, [], index)).toBe(all);
  });

  it('offers chips only for the types the set has, keeping the chosen one', () => {
    const { index } = library();
    const unsorted = index.query({ kind: 'inbox' }, {}, NOW, cal);
    const chips = homeChips(unsorted, index, []);
    expect(chips.map((c) => c.filter)).toEqual(['links', 'quickNotes', 'lots']);
    expect(chips.find((c) => c.filter === 'quickNotes')?.count).toBe(2);
    // An active type with nothing left still shows, so it can be turned off.
    expect(homeChips(unsorted, index, ['images']).map((c) => c.filter)).toContain('images');
    expect(HOME_TYPES.map((c) => c.filter)).toEqual([
      'images',
      'links',
      'quickNotes',
      'items',
      'lots',
      'files',
      'reading',
    ]);
  });

  it('orders by the Display sort; Random is the same for a seed', () => {
    const { index } = library();
    const all = index.query({ kind: 'all' }, {}, NOW, cal);
    expect(orderItems(all, 'newest', 1)).toEqual(all);
    const updated = orderItems(all, 'updated', 1);
    expect(ids(updated)).toEqual(ids([...all].reverse()));
    const a = orderItems(all, 'random', 42);
    expect(orderItems(all, 'random', 42)).toEqual(a);
    expect(ids(orderItems(all, 'random', 43))).not.toEqual(ids(a));
    expect(ids(a).sort()).toEqual(ids(all).sort());
  });

  // AU-8's sweep: a note just saved here has no created_at or updated_at until the server answers,
  // and "Recently changed" put it after everything, at the end of the feed.
  it('puts an item the server has not answered for yet by its own time, not last', () => {
    const { index } = library();
    const all = index.query({ kind: 'all' }, {}, NOW, cal);
    const fresh = { id: uuid7(), type: 'note', body_md: 'just saved', deleted_at: null };
    expect(ids(orderItems([...all, fresh], 'updated', 1))[0]).toBe(fresh.id);
  });

  it('shows pins on a collection page only, never in the feed (WP-10.37)', () => {
    expect(showPins(parseRoute('#/'), false)).toBe(false);
    expect(showPins(parseRoute('#/inbox'), false)).toBe(false);
    expect(showPins(parseRoute('#/?filter=images'), false)).toBe(false);
    expect(showPins(parseRoute('#/favorites'), false)).toBe(false);
    expect(showPins(parseRoute('#/type/images'), false)).toBe(false);
    expect(showPins(parseRoute('#/c/x'), false)).toBe(true);
    expect(showPins(parseRoute('#/c/x'), true)).toBe(false);
  });

  it('counts a collection with its subcollections, each item once (R-12)', () => {
    const { index, home, kitchen, lisbon } = library();
    expect(collectionCount(index, home.id, cal)).toBe(2);
    expect(collectionCount(index, kitchen.id, cal)).toBe(2);
    expect(collectionCount(index, lisbon.id, cal)).toBe(1);
    const counts = sidebarCounts(index, NOW, cal);
    expect(counts.collections.get(home.id)).toBe(2);
    expect(counts.home).toEqual(homeSetCounts(index, NOW, cal));
  });
});
