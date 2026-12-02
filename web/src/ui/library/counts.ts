// The numbers beside each sidebar entry and on Home's set control: the length of that scope's
// view, with no filters. One rule for collections everywhere (R-12, audit #21): a collection counts
// its own items and its subcollections' items, each item once, as its page shows them.
import type { Row } from '@saver/extension/sync/merge';
import type { Calendar } from '@/core/calendar';
import { CATEGORIES, type Category, type LibraryIndex, type Scope } from '@/core/scope';

export interface SidebarCounts {
  /** Home's two sets: "Not in a collection" (the Inbox scope) and "Everything" (All). */
  home: { unsorted: number; all: number };
  inbox: number;
  all: number;
  favorites: number;
  trash: number;
  /** Read later: reading items not marked read (WP-10.55). */
  later: number;
  categories: Record<Category, number>;
  collections: Map<string, number>;
}

const members = new WeakMap<LibraryIndex, { cal: Calendar; byId: Map<string, Row[]> }>();

/** Each collection's items, as its view shows them, found once per index for every reader. */
export function collectionMembers(index: LibraryIndex, cal: Calendar): Map<string, Row[]> {
  const known = members.get(index);
  if (known && known.cal === cal) return known.byId;
  const now = Date.now();
  const byId = new Map(
    index.collections.map((c) => [
      c.id,
      index.query({ kind: 'collection', id: c.id }, {}, now, cal),
    ]),
  );
  members.set(index, { cal, byId });
  return byId;
}

/** A collection's count: its own and its subcollections' live items, each once (R-12). */
export function collectionCount(index: LibraryIndex, collectionId: string, cal: Calendar): number {
  return collectionMembers(index, cal).get(collectionId)?.length ?? 0;
}

export function sidebarCounts(index: LibraryIndex, now: number, cal: Calendar): SidebarCounts {
  const n = (scope: Scope) => index.query(scope, {}, now, cal).length;
  const byCollection = collectionMembers(index, cal);
  const inbox = n({ kind: 'inbox' });
  const all = n({ kind: 'all' });
  return {
    home: { unsorted: inbox, all },
    inbox,
    all,
    favorites: n({ kind: 'favorites' }),
    trash: n({ kind: 'trash' }),
    later: n({ kind: 'later' }),
    categories: Object.fromEntries(
      CATEGORIES.map((c) => [c, n({ kind: 'category', category: c })]),
    ) as Record<Category, number>,
    collections: new Map([...byCollection].map(([id, items]) => [id, items.length])),
  };
}
