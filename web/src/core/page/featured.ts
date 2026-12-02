// Featured links (ADR-0018 §5, WP-10.34): a page shows an item of one of its descendants as a
// link, never a copy or a membership. A link is the item's place on the page
// (uuid_v5(NS_COLLECTION_PLACE, '<page>:<item>')) with `featured: true`; it is placed in rows and
// "Everything else" as a member is. Pure: rows in, the links on show out.
//
// A link shows while the item is live (not in Trash, not purged), is not a direct member of the
// page, the place says featured, and the item has a home in the page's subtree (`homeIn`). Else it
// is dormant: nothing changes, and it shows again when all of these hold again.
import type { Row } from '@saver/extension/sync/merge';
import { compareKeys } from '../sortKey';
import type { Hierarchy } from '../hierarchy';
import { sortForScope, type LibraryIndex } from '../scope';
import { placeId } from './ids';

/** The page rows of every collection a reader needs (`page_blocks`, `collection_places`). */
export interface PlaceIndex {
  blocks: Row[];
  places: Row[];
}

export interface FeaturedLink {
  itemId: string;
  /** The item's nearest collection under the page: the tag on its card names it. */
  homeId: string;
  placeId: string;
}

/** The links on show on `page`, in place-row order (the page orders them as members). */
export function featuredOn(
  page: string,
  h: Hierarchy,
  index: LibraryIndex,
  places: PlaceIndex,
): FeaturedLink[] {
  const chosen = new Map<string, Row>();
  for (const p of places.places) {
    if (p.collection_id !== page || p.featured !== true || p.deleted_at != null) continue;
    const itemId = typeof p.item_id === 'string' ? p.item_id : null;
    if (!itemId) continue;
    const have = chosen.get(itemId);
    const canonical = placeId(page, itemId);
    if (
      !have ||
      (p.id === canonical && have.id !== canonical) ||
      (have.id !== canonical && compareKeys(p.id, have.id) < 0)
    ) {
      chosen.set(itemId, p);
    }
  }
  const out: FeaturedLink[] = [];
  for (const [itemId, p] of chosen) {
    const item = index.byId.get(itemId);
    if (!item || item.deleted_at != null || item.purged_at != null || item.type == null) continue;
    if (index.inSpace(itemId, page)) continue;
    const homeId = h.homeIn(itemId, page);
    if (homeId === null || homeId === page) continue;
    out.push({ itemId, homeId, placeId: p.id });
  }
  return out;
}

/** The items a page holds: its direct members, then its links (each once), newest first. */
export function pageMembers(page: string, index: LibraryIndex, links: FeaturedLink[]): Row[] {
  const own = index.membersOf(page);
  if (!links.length) return own;
  const linked = links.map((l) => index.byId.get(l.itemId)!);
  return sortForScope([...own, ...linked], false);
}
