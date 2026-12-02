// Where a collection page with tabs shows its cards, and which blocks show on every tab (the user,
// 2026-11-29: "Why are ALL cards always pinned to bottom? ... We should be able to have them in
// their own tab, rename that tab Pins or Ideas etc. ... And not have it frozen in every page. I'd
// rather it be the whiteboard"; "choose ones to have frozen"). Pure, from the page model; the
// edits that go with it take the running edit's tx, so each is one undo step.
//
// - The cards (the items in no row, "Everything else", and the read-down sections) have a tab of
//   their own: a `tab` block whose props say `cards: true`. A page with tabs and no such block
//   shows a derived one, "Cards", last: no write until the user edits it (renames or moves it,
//   puts a block in it), and that edit writes its block first, in the same undo step. So a page
//   that had tabs before 2026-11-29 gets the tab without a migration or a write on view. Its id is
//   computed from the collection's (ids.ts cardsTabId), so two browsers that write it offline
//   write one row (block_props merge per key). Should two tabs still say `cards: true` (that id
//   was deleted, then the tab written again), the one with the computed id, else the first, is
//   the Cards tab; the other is an ordinary tab and loses the flag when it is next renamed.
// - The page style's `cards_place` takes them out of their tab: 'every' shows them on every tab,
//   below its blocks (the way it was), 'first' under the first tab (what removing the Cards tab
//   does). Meanwhile a Cards tab block with no blocks of its own hides, so going back to a tab of
//   their own brings back its name and place.
// - A block whose props say `frozen: true` ("Show on every tab") shows on every tab, above the
//   tab's own blocks, in page order (the body's, then each tab's), and not among its tab's blocks.
//   On top, so switching tabs never moves it, and the tabs stay under the page's head. A tab
//   deleted with its blocks keeps its frozen ones: they go to the end of the body, still frozen.
// - A page without tabs ignores all three: its cards are under its blocks, every block in place.
import type { PageTx } from './editor';
import { cardsTabId } from './ids';
import type { Block, Page } from './model';
import type { CardsPlace } from './style';

/** The derived Cards tab's id (block ids are UUIDs, so no block has it). */
export const CARDS_TAB = 'cards';

/** One tab of the tab bar: the page body (id null, "Overview"), a tab block, or the derived Cards tab. */
export interface TabEntry {
  id: string | null;
  /** The tab's block; null for the body and the derived Cards tab. */
  block: Block | null;
  /** The tab the cards have to themselves. */
  cards: boolean;
}

export interface TabLayout {
  /** The page shows a tab bar. */
  tabbed: boolean;
  /** The tab bar, in order: the body when it has blocks, the tabs, the derived Cards tab. */
  order: TabEntry[];
  /** The tab the cards have to themselves (a block id or CARDS_TAB); null when they are elsewhere. */
  cardsTab: string | null;
  /** The Cards tab's block, when it has one (also while it hides). */
  cardsBlock: Block | null;
  /** The blocks shown on every tab, in page order. */
  frozen: Block[];
  place: CardsPlace;
  /** The collection, for the Cards tab block's computed id. */
  collectionId?: string;
}

export const isCardsTab = (b: Block) => b.kind === 'tab' && b.props.cards === true;

/** "Show on every tab": any block but a tab or a board's node. */
export const isFrozen = (b: Block) =>
  b.props.frozen === true && b.kind !== 'tab' && b.kind !== 'node';

/**
 * Whether a block can show on every tab: one of the body's or a tab's own blocks (rows included:
 * a row of cards on every tab is a "pinned" row), not a tab or anything inside another block.
 */
export const canFreeze = (page: Pick<Page, 'byId'>, b: Block) =>
  b.kind !== 'tab' &&
  b.kind !== 'node' &&
  (b.parent === null || page.byId.get(b.parent)?.kind === 'tab');

export function tabLayout(
  page: Pick<Page, 'blocks' | 'tabs' | 'style'>,
  collectionId?: string,
): TabLayout {
  const place = page.style.cardsPlace;
  const computed = collectionId ? cardsTabId(collectionId) : null;
  const flagged = page.tabs.filter(isCardsTab);
  const cardsBlock = flagged.find((b) => b.id === computed) ?? flagged[0] ?? null;
  const order: TabEntry[] = [];
  if (page.tabs.length) {
    if (page.blocks.length) order.push({ id: null, block: null, cards: false });
    for (const tab of page.tabs) {
      const own = tab === cardsBlock && place === 'tab';
      // Out of a job, an empty Cards tab waits hidden (its name and place kept).
      if (tab === cardsBlock && !own && tab.children.length === 0) continue;
      order.push({ id: tab.id, block: tab, cards: own });
    }
    if (!cardsBlock && place === 'tab') order.push({ id: CARDS_TAB, block: null, cards: true });
  }
  // The body alone (its tabs all hidden) is no tab bar: the page shows as one without tabs.
  const tabbed = order.some((e) => e.id !== null);
  const frozen = tabbed
    ? [
        ...page.blocks.filter(isFrozen),
        ...page.tabs.flatMap((tab) => tab.children.filter(isFrozen)),
      ]
    : [];
  const cardsTab = tabbed ? (order.find((e) => e.cards)?.id ?? null) : null;
  return { tabbed, order, cardsTab, cardsBlock, frozen, place, collectionId };
}

/** Whether the tab on show (null: the body) shows the cards. */
export function cardsShownOn(layout: TabLayout, tabId: string | null): boolean {
  if (!layout.tabbed || layout.place === 'every') return true;
  if (layout.place === 'first') return layout.order[0]?.id === tabId;
  return layout.cardsTab === tabId;
}

/**
 * The tab to show: the one picked while the tab bar has it, else the page's first. The derived
 * Cards tab, once written, is its block's tab.
 */
export function shownTabIn(
  page: Pick<Page, 'activeTab'>,
  layout: TabLayout,
  picked: string | null | undefined,
): string | null {
  if (!layout.tabbed) return null;
  const ids = layout.order.map((e) => e.id);
  if (picked === CARDS_TAB && layout.cardsTab !== null) return layout.cardsTab;
  if (picked !== undefined && ids.includes(picked)) return picked;
  return ids.includes(page.activeTab) ? page.activeTab : ids[0];
}

/** The blocks a tab shows as its own: not the frozen ones, which every tab shows above them. */
export function ownBlocks(
  page: Pick<Page, 'blocks' | 'byId'>,
  layout: TabLayout,
  tabId: string | null,
): Block[] {
  if (!layout.tabbed) return page.blocks;
  if (tabId === CARDS_TAB) return [];
  const list = tabId === null ? page.blocks : (page.byId.get(tabId)?.children ?? []);
  return list.some(isFrozen) ? list.filter((b) => !isFrozen(b)) : list;
}

/** The tabs that can move (all but the body), in order. */
export const movableTabs = (layout: TabLayout): string[] =>
  layout.order.flatMap((e) => (e.id === null ? [] : [e.id]));

/** The tab blocks as the tab bar shows them, in order (a hidden Cards tab is not among them). */
const shownTabBlocks = (layout: TabLayout): string[] =>
  layout.order.flatMap((e) => (e.block ? [e.block.id] : []));

/**
 * The Cards tab's block id: its block, or the derived tab's written now (props `cards: true` and
 * `extra`) at `index` of the tabs on show, by default last.
 */
export async function writeCardsTab(
  tx: PageTx,
  layout: TabLayout,
  extra: Record<string, unknown> = {},
  index?: number,
): Promise<string> {
  if (layout.cardsBlock) {
    if (Object.keys(extra).length) await tx.updateBlock(layout.cardsBlock.id, extra);
    return layout.cardsBlock.id;
  }
  const shown = shownTabBlocks(layout);
  const id = layout.collectionId ? cardsTabId(layout.collectionId) : undefined;
  return tx.addBlock('tab', { cards: true, ...extra }, { index: index ?? shown.length }, shown, {
    id,
  });
}

/** A tab's block id, writing the derived Cards tab's first. */
export const tabBlockId = (tx: PageTx, layout: TabLayout, id: string): Promise<string> =>
  id === CARDS_TAB ? writeCardsTab(tx, layout) : Promise.resolve(id);

/**
 * Moves tab `id` to `to` among the tabs that move (the body stays first). The derived Cards tab
 * is written first when it moves, or when another tab moves past it. Returns the moved tab's id.
 */
export async function moveTabTo(
  tx: PageTx,
  layout: TabLayout,
  id: string,
  to: number,
): Promise<string> {
  const ids = movableTabs(layout);
  const from = ids.indexOf(id);
  if (from < 0 || to < 0 || to >= ids.length || from === to) return id;
  const final = [...ids];
  final.splice(to, 0, ...final.splice(from, 1));
  // The derived tab is the last, so the tabs before its new place are all blocks.
  if (id === CARDS_TAB) return writeCardsTab(tx, layout, {}, to);
  // Still last after the move, the derived tab needs no block; else it is written last first.
  const real =
    ids.includes(CARDS_TAB) && final.at(-1) !== CARDS_TAB ? await writeCardsTab(tx, layout) : null;
  const blocks = (list: string[]) =>
    list.flatMap((x) => (x !== CARDS_TAB ? [x] : real ? [real] : []));
  await tx.moveBlock(id, { index: blocks(final).indexOf(id) }, blocks(ids));
  return id;
}

/** Moves a block to the end of tab `tabId` (null: the body), writing the derived Cards tab first. */
export async function moveBlockToTab(
  tx: PageTx,
  page: Pick<Page, 'blocks' | 'byId'>,
  layout: TabLayout,
  blockId: string,
  tabId: string | null,
): Promise<void> {
  const target = tabId === null ? null : await tabBlockId(tx, layout, tabId);
  const list = target === null ? page.blocks : (page.byId.get(target)?.children ?? []);
  const ids = list.map((b) => b.id).filter((x) => x !== blockId);
  await tx.moveBlock(blockId, { parent: target, index: ids.length }, ids);
}

/**
 * Deletes a tab with its blocks, but not the ones shown on every tab: those go to the end of the
 * body first (they showed on every tab; a delete from one would take them from all). With
 * `keepBlocks`, all its blocks go there (the editor's keepChildren).
 */
export async function deleteTab(
  tx: PageTx,
  page: Pick<Page, 'blocks' | 'byId'>,
  tabId: string,
  options: { keepBlocks?: boolean } = {},
): Promise<void> {
  if (options.keepBlocks) return tx.deleteBlock(tabId, { keepChildren: true });
  const body = page.blocks.map((b) => b.id);
  for (const b of page.byId.get(tabId)?.children ?? []) {
    if (!isFrozen(b)) continue;
    await tx.moveBlock(b.id, { parent: null, index: body.length }, [...body]);
    body.push(b.id);
  }
  await tx.deleteBlock(tabId);
}

/** The blocks a tab deleted with its blocks takes with it (not the ones on every tab). */
export const deletedWith = (tab: Block | null) =>
  tab ? tab.children.filter((b) => !isFrozen(b)).length : 0;

/**
 * Sets where the cards show. Removing the Cards tab ('first') deletes a Cards tab block that holds
 * blocks of its own, which go to the end of the body (`deleteBlocks`: with it, but for the ones on
 * every tab); an empty one just hides. Back to a tab of their own, a Cards tab block with nothing
 * on it shows again.
 */
export async function placeCards(
  tx: PageTx,
  layout: TabLayout,
  place: CardsPlace,
  options: { remove?: boolean; deleteBlocks?: boolean; page?: Pick<Page, 'blocks' | 'byId'> } = {},
): Promise<void> {
  const tab = layout.cardsBlock;
  if (options.remove && tab && tab.children.length) {
    if (options.deleteBlocks && options.page) await deleteTab(tx, options.page, tab.id);
    else await tx.deleteBlock(tab.id, { keepChildren: true });
  }
  await tx.setStyle({ cards_place: place === 'tab' ? null : place });
}
