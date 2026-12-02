// A collection's page as the library window holds it (WP-10.15, ADR-0013 §3; the user,
// 2026-11-07: "rows ... pinned to top ... all unrowed ones go beneath the rows"). One page model
// and one editor per collection, the tab on show, and the items in the order the page shows them
// (rows of the blocks on every tab, rows of the tab in block order, then "Everything else" and
// the read-down sections where the cards show: core/page/tabs.ts, 2026-11-29), so selection
// ranges, the arrow keys and the overlay's next and previous follow what the user sees.
import type { Row } from '@saver/extension/sync/merge';
import { useCallback, useMemo, useRef, useState } from 'react';
import { PageEditor, type PageSeed } from '@/core/page/editor';
import { featuredOn, pageMembers, type FeaturedLink, type PlaceIndex } from '@/core/page/featured';
import { buildPage, type Block, type Page } from '@/core/page/model';
import { isNotebook } from '@/core/page/notebook';
import { readDownSections } from '@/core/page/read_down';
import { normalizePageStyle } from '@/core/page/style';
import { cardsShownOn, ownBlocks, shownTabIn, tabLayout, type TabLayout } from '@/core/page/tabs';
import { sortForScope, type LibraryIndex } from '@/core/scope';
import type { Prefs } from '@/prefs/prefs';
import { usePageRows } from '@/data/library';
import { useApp } from '@/ui/app/context';
import type { Route } from '@/ui/route';
import { pageSeed } from '@/ui/settings/CollectionStyle';
import { ruleMatcher } from './rules';

/** The container id of "Everything else". */
export const REST = 'rest';
/** A read-down section's container id: `down:<child collection id>` (ADR-0018 §3). */
export const DOWN = 'down:';
export const isDown = (container: string | null | undefined) =>
  Boolean(container?.startsWith(DOWN));

/** A read-down section: a direct child's subtree items, in its page's order. */
export interface Section {
  childId: string;
  container: Container;
}

export interface Container {
  /** A row's block id, or REST. */
  id: string;
  block: Block | null;
  items: Row[];
}

export interface PageController {
  collectionId: string;
  collection: Row | null;
  page: Page;
  editor: PageEditor;
  /** The tab on show: null for the page body (and a page without tabs), else a tab id or CARDS_TAB. */
  activeTabId: string | null;
  setActiveTabId(id: string | null): void;
  /** The tab bar, where the cards show, and the blocks on every tab. */
  tabs: TabLayout;
  /** The tab on show shows the cards ("Everything else" and the read-down sections). */
  cardsHere: boolean;
  /** The top-level blocks of the tab on show, in order (not the ones on every tab). */
  blocks: Block[];
  /** The rows of the blocks on every tab and of the tab on show, then "Everything else" there. */
  containers: Container[];
  /** Every item the tab shows, in page order. */
  order: Row[];
  /** The browser's old local style of the collection, before the page has its own. */
  seed: PageSeed | null;
  /** The featured links on show (ADR-0018 §5), by item. */
  links: ReadonlyMap<string, FeaturedLink>;
  /** The read-down sections, after the page's own blocks (empty when read-down is off). */
  sections: Section[];
  /** The collection an item's card tags (a link's or a deeper section item's home). */
  homes: ReadonlyMap<string, string>;
}

/**
 * The collection a scope shows as a page: a live collection, with no search, saved search or
 * library page over it. A search shows the normal results grid instead (ADR-0013 §3).
 */
export function pageCollection(route: Route, searching: boolean, index: LibraryIndex) {
  if (route.page || route.search || searching) return null;
  if (route.scope.kind !== 'collection') return null;
  return index.collectionById.has(route.scope.id) ? route.scope.id : null;
}

/** The rows of `blocks`, then "Everything else" when the cards show (`rest`). */
export function pageContainers(page: Page, blocks: readonly Block[], rest = true): Container[] {
  const out: Container[] = [];
  for (const b of blocks) {
    // A notebook's pages are not cards (core/page/notebook.ts): no container of cards.
    if (b.kind === 'row' && !isNotebook(b))
      out.push({ id: b.id, block: b, items: page.rows.get(b.id) ?? [] });
  }
  if (rest) out.push({ id: REST, block: null, items: page.rest });
  return out;
}

const NO_ROWS: Row[] = [];

export function useCollectionPage(
  collectionId: string | null,
  members: Row[],
  options: { editor?: PageEditor } = {},
): PageController | null {
  const { account, library, prefs, calendar } = useApp();
  const id = collectionId ?? '';
  const matchRule = useMemo(() => ruleMatcher(library.index, calendar), [library.index, calendar]);
  // The page's own rows, in a query of their own (phase-7 review cr #6). Null while the first
  // read runs: then there is no page yet, rather than a page without its rows.
  const { index } = library;
  const tree = index.hierarchy;
  // The page rows of every collection below, for read-down and featured links (ADR-0018).
  const belowKey = useMemo(
    () => (collectionId ? tree.descendants(collectionId).sort().join(',') : ''),
    [tree, collectionId],
  );
  const rows = usePageRows(account, collectionId, belowKey);
  const blocksRows = rows?.blocks ?? NO_ROWS;
  const placeRows = rows?.places ?? NO_ROWS;
  const below = rows?.below;
  const placeIndex: PlaceIndex = useMemo(
    () => ({
      blocks: below ? [...blocksRows, ...below.blocks] : blocksRows,
      places: below ? [...placeRows, ...below.places] : placeRows,
    }),
    [blocksRows, placeRows, below],
  );
  const linkList = useMemo(
    () => (collectionId ? featuredOn(id, tree, index, placeIndex) : []),
    [collectionId, id, tree, index, placeIndex],
  );
  // The page's own items: its direct members (and a smart space's matches) in the scope shown,
  // then its featured links.
  const own = useMemo(() => {
    if (!collectionId) return NO_ROWS;
    const direct = members.filter((m) => index.inSpace(m.id, id));
    if (!linkList.length) return direct;
    const shown = new Set(direct.map((m) => m.id));
    const linked = pageMembers(id, index, linkList).filter((m) => !shown.has(m.id));
    return sortForScope([...direct, ...linked], false);
  }, [collectionId, members, index, id, linkList]);
  const page = useMemo(
    () =>
      buildPage({
        collectionId: id,
        blocks: blocksRows,
        places: placeRows,
        members: own,
        matchRule,
      }),
    [id, blocksRows, placeRows, own, matchRule],
  );
  const readDown = normalizePageStyle(page.page?.block_props).readDown;
  const sections = useMemo((): Section[] => {
    if (!collectionId || readDown === 'off') return [];
    return readDownSections(id, tree, index, placeIndex, matchRule).map((s) => ({
      childId: s.childId,
      container: {
        id: DOWN + s.childId,
        block: null,
        items: s.items.map((i) => index.byId.get(i.itemId)!),
      },
    }));
  }, [collectionId, readDown, id, tree, index, placeIndex, matchRule]);
  const links = useMemo(() => new Map(linkList.map((l) => [l.itemId, l])), [linkList]);
  const homes = useMemo(() => {
    const m = new Map<string, string>();
    for (const l of linkList) m.set(l.itemId, l.homeId);
    if (collectionId) {
      for (const s of sections) {
        for (const item of s.container.items) {
          const home = tree.homeIn(item.id, s.childId);
          if (home && home !== s.childId) m.set(item.id, home);
        }
      }
    }
    return m;
  }, [linkList, sections, tree, collectionId]);
  const pageRef = useRef(page);
  pageRef.current = page;
  const seed = useMemo(() => pageSeed(prefs as Prefs, id), [prefs, id]);
  const seedRef = useRef(seed);
  seedRef.current = seed;
  const injected = options.editor;
  const editor = useMemo(
    () =>
      injected ??
      new PageEditor(account, id, () => pageRef.current, { seed: () => seedRef.current }),
    [injected, account, id],
  );
  // The tab picked, per collection; undefined follows the page.
  const [picked, setPicked] = useState<{ collection: string; tab: string | null } | null>(null);
  const tabs = useMemo(() => tabLayout(page, id), [page, id]);
  const activeTabId = shownTabIn(page, tabs, picked?.collection === id ? picked.tab : undefined);
  const blocks = useMemo(() => ownBlocks(page, tabs, activeTabId), [page, tabs, activeTabId]);
  const cardsHere = cardsShownOn(tabs, activeTabId);
  const containers = useMemo(
    () => pageContainers(page, [...tabs.frozen, ...blocks], cardsHere),
    [page, tabs, blocks, cardsHere],
  );
  const order = useMemo(
    () =>
      [...containers, ...(cardsHere ? sections.map((s) => s.container) : [])].flatMap(
        (c) => c.items,
      ),
    [containers, sections, cardsHere],
  );
  // One function for the life of the collection: the page context depends on it, and a new one
  // on every render of the library window would draw every block again (review of WP-10.15).
  const setActiveTabId = useCallback(
    (tab: string | null) => setPicked({ collection: id, tab }),
    [id],
  );
  const collection = collectionId ? (library.index.collectionById.get(collectionId) ?? null) : null;
  const loaded = rows !== null;
  return useMemo(
    () =>
      collectionId && loaded
        ? {
            collectionId,
            collection,
            page,
            editor,
            activeTabId,
            setActiveTabId,
            tabs,
            cardsHere,
            blocks,
            containers,
            order,
            seed,
            links,
            sections,
            homes,
          }
        : null,
    [
      collectionId,
      loaded,
      collection,
      page,
      editor,
      activeTabId,
      setActiveTabId,
      tabs,
      cardsHere,
      blocks,
      containers,
      order,
      seed,
      links,
      sections,
      homes,
    ],
  );
}
