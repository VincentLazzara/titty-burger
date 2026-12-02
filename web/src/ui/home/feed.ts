// Home's feed (WP-10.21, R-02 to R-04, R-09): the set is the Inbox scope ("Not in a collection")
// or the All scope ("Everything"); Favorites and one type at a time narrow it as UI filters over
// the scope's items, so the scope and chip grammar shared with SaverCore does not change. The
// Display sort orders it; Random deals the same order for the same seed.
import type { Row } from '@saver/extension/sync/merge';
import type { Calendar } from '@/core/calendar';
import type { LibraryIndex } from '@/core/scope';
import { createdMs, timeOf } from '@/core/scope';
import { compareKeys } from '@/core/sortKey';
import type { HomeFilter, Route } from '@/ui/route';
import { hand } from '@/ui/library/shuffle';

type TypeFilter = Exclude<HomeFilter, 'favorites'>;

/** The type chips of Home, in order, with the item types each one shows (R-03). */
export const HOME_TYPES: readonly { filter: TypeFilter; types: readonly string[] }[] = [
  { filter: 'images', types: ['image', 'snip'] },
  { filter: 'links', types: ['link', 'bookmark'] },
  { filter: 'quickNotes', types: ['note', 'text'] },
  { filter: 'items', types: ['product'] },
  { filter: 'lots', types: ['auction'] },
  { filter: 'files', types: ['file'] },
  { filter: 'reading', types: ['article', 'video'] },
];

/** Types a filter from an older address shows (#/?filter=bookmarks, #/?filter=ideas). */
const OTHER_TYPES: Partial<Record<TypeFilter, readonly string[]>> = {
  bookmarks: ['bookmark'],
  ideas: ['text'],
};

function typesOf(filter: TypeFilter): readonly string[] {
  return HOME_TYPES.find((c) => c.filter === filter)?.types ?? OTHER_TYPES[filter] ?? [];
}

function isType(item: Row, filter: TypeFilter, index: LibraryIndex): boolean {
  if (typesOf(filter).includes(item.type as string)) return true;
  // A bookmark made readable is Reading too, as in the type view.
  return filter === 'reading' && index.readable.has(item.id);
}

/** The items that pass every filter; no filter returns the list itself. */
export function filterHome(items: Row[], filters: readonly HomeFilter[], index: LibraryIndex) {
  if (!filters.length) return items;
  return items.filter((item) =>
    filters.every((f) => (f === 'favorites' ? Boolean(item.favorite) : isType(item, f, index))),
  );
}

export interface HomeChip {
  filter: TypeFilter;
  count: number;
}

/**
 * The type chips for a set: the types it has, with their counts after the Favorites filter; an
 * active type always shows so it can be turned off.
 */
export function homeChips(
  items: Row[],
  index: LibraryIndex,
  filters: readonly HomeFilter[],
): HomeChip[] {
  const base = filters.includes('favorites') ? items.filter((i) => i.favorite) : items;
  return HOME_TYPES.map(({ filter }) => ({
    filter,
    count: base.filter((item) => isType(item, filter, index)).length,
  })).filter((c) => c.count > 0 || filters.includes(c.filter));
}

export function homeSetCounts(index: LibraryIndex, now: number, cal: Calendar) {
  return {
    unsorted: index.query({ kind: 'inbox' }, {}, now, cal).length,
    all: index.query({ kind: 'all' }, {}, now, cal).length,
  };
}

// An item the server has not answered for yet has neither time: its own (createdMs, the id's
// time) puts a note just saved first, not last (AU-8's sweep; layout/stamps.ts reads it the same).
const updatedMs = (item: Row) => timeOf(item.updated_at) ?? createdMs(item);

/**
 * The items in the Display sort: as the scope gives them (newest first, Trash by deletion),
 * recently updated first, or a shuffle that the same seed deals the same way (R-04).
 */
export function orderItems(items: Row[], sort: 'newest' | 'updated' | 'random', seed: number) {
  if (sort === 'updated')
    return [...items].sort((a, b) => updatedMs(b) - updatedMs(a) || compareKeys(b.id, a.id));
  if (sort === 'random') return hand(items, seed, items.length);
  return items;
}

/**
 * Pins show on a collection page only, not under a search (WP-10.37, feedback B4: "remove pin from
 * all feed, should be in collections only"; before, on Home: R-09). Favorite stays everywhere.
 */
export function showPins(route: Route, searching: boolean): boolean {
  return !route.page && route.scope.kind === 'collection' && !searching;
}
