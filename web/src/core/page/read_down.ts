// The parent page reads down (ADR-0018 §3, WP-10.33): after a page's own blocks, one section per
// direct child in sibling order, holding the child's subtree items in the order the child's own
// page shows them (its rows in order, then "Everything else"), then each grandchild's the same
// way. Each item shows once, under the first section that has it; an item that is a direct member
// of the page shows only among the page's own items. Sections are derived, never stored.
import type { Row } from '@saver/extension/sync/merge';
import type { Hierarchy } from '../hierarchy';
import type { LibraryIndex } from '../scope';
import { featuredOn, pageMembers, type PlaceIndex } from './featured';
import { buildPage } from './model';

export interface ReadDownItem {
  itemId: string;
  /** The item's nearest collection under the section's child (the child itself, or deeper). */
  homeId: string;
}

export interface ReadDownSection {
  childId: string;
  items: ReadDownItem[];
}

type MatchRule = (item: Row, chips: readonly string[]) => boolean;

/** The items of one collection's page in the order it shows them (rows, then the rest). */
export function pageOrder(
  collectionId: string,
  h: Hierarchy,
  index: LibraryIndex,
  places: PlaceIndex,
  matchRule?: MatchRule,
): Row[] {
  const mine = (r: Row) => r.collection_id === collectionId;
  const page = buildPage({
    collectionId,
    blocks: places.blocks.filter(mine),
    places: places.places.filter(mine),
    members: pageMembers(collectionId, index, featuredOn(collectionId, h, index, places)),
    matchRule,
  });
  const out: Row[] = [];
  const rows = [...page.blocks, ...page.tabs.flatMap((t) => t.children)].filter(
    (b) => b.kind === 'row',
  );
  for (const b of rows) out.push(...(page.rows.get(b.id) ?? []));
  out.push(...page.rest);
  return out;
}

export function readDownSections(
  page: string,
  h: Hierarchy,
  index: LibraryIndex,
  places: PlaceIndex,
  matchRule?: MatchRule,
): ReadDownSection[] {
  const seen = new Set<string>();
  const sections: ReadDownSection[] = [];
  for (const child of h.children(page)) {
    const items: ReadDownItem[] = [];
    for (const c of [child.id, ...h.descendants(child.id)]) {
      for (const item of pageOrder(c, h, index, places, matchRule)) {
        if (seen.has(item.id) || index.inSpace(item.id, page)) continue;
        const homeId = h.homeIn(item.id, child.id);
        if (homeId === null) continue; // a link on the child's page to an item outside it
        seen.add(item.id);
        items.push({ itemId: item.id, homeId });
      }
    }
    sections.push({ childId: child.id, items });
  }
  return sections;
}
