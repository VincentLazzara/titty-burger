// vitest:page_tabs (the user, 2026-11-29: "Why are ALL cards always pinned to bottom? ... have them
// in their own tab, rename that tab Pins or Ideas ... I'd rather it be the whiteboard [on every
// tab]"): where a page with tabs shows its cards and which blocks show on every tab. The tab bar
// with a derived Cards tab, a Cards tab block, `cards_place`, frozen blocks; and through the real
// editor, the edits that write the derived tab first, each one undo step.
import { describe, expect, it } from 'vitest';
import type { Row } from '@saver/extension/sync/merge';
import { offlineAccount, seed } from '../../test/account';
import { PageEditor } from './editor';
import { cardsTabId, pageBlockId } from './ids';
import { buildPage, type Page } from './model';
import {
  CARDS_TAB,
  cardsShownOn,
  isFrozen,
  moveBlockToTab,
  moveTabTo,
  movableTabs,
  ownBlocks,
  placeCards,
  shownTabIn,
  canFreeze,
  deleteTab,
  tabLayout,
  writeCardsTab,
} from './tabs';

const USER = '01920000-0000-7000-8000-00000000000f';
const C = '01920000-0000-7000-8000-0000000000c1';
const id = (n: number) => `01920000-0000-7000-8000-${n.toString(16).padStart(12, '0')}`;
const BOARD = id(0xb1);
const TODO = id(0xa1);
const NOTES = id(0xa2);
const ITEMS = [id(0x101), id(0x102), id(0x103)];

const block = (
  bid: string,
  kind: string,
  key: string,
  props: Record<string, unknown> = {},
  parent: string | null = null,
): Row => ({
  id: bid,
  collection_id: C,
  parent_id: parent,
  kind,
  sort_key: key,
  block_props: props,
  deleted_at: null,
});
const pageRow = (props: Record<string, unknown>): Row => block(pageBlockId(C), 'page', '', props);
const item = (itemId: string): Row => ({
  id: itemId,
  type: 'image',
  deleted_at: null,
  purged_at: null,
  field_versions: {},
});

/** The Organization page as the user has it: a board in the body, then To Do and Notes. */
const ORGANIZATION = [
  block(BOARD, 'board', 'zt', { title: 'Organization', height: 480 }),
  block(TODO, 'tab', 'V', { name: 'To Do' }),
  block(NOTES, 'tab', 'l', { name: 'Notes' }),
  block(id(0xc1), 'text', 'V', { style: 'todo' }, TODO),
  block(id(0xc2), 'text', 'V', { style: 'body' }, NOTES),
];

const pageOf = (blocks: Row[]): Page =>
  buildPage({ collectionId: C, blocks, places: [], members: ITEMS.map(item) });
const names = (p: Page) => tabLayout(p).order.map((e) => e.id);

describe('the tab bar', () => {
  it('a page without tabs keeps its cards under its blocks, every block in place', () => {
    const p = pageOf([block(BOARD, 'board', 'a', { frozen: true })]);
    const layout = tabLayout(p);
    expect(layout).toMatchObject({ tabbed: false, order: [], cardsTab: null, frozen: [] });
    expect(cardsShownOn(layout, null)).toBe(true);
    expect(ownBlocks(p, layout, null).map((b) => b.id)).toEqual([BOARD]);
    expect(shownTabIn(p, layout, undefined)).toBeNull();
  });

  it('gives a page that has tabs a derived Cards tab, last, and the cards only there', () => {
    const p = pageOf(ORGANIZATION);
    const layout = tabLayout(p);
    expect(names(p)).toEqual([null, TODO, NOTES, CARDS_TAB]);
    expect(layout.cardsTab).toBe(CARDS_TAB);
    expect(layout.cardsBlock).toBeNull();
    expect([null, TODO, NOTES, CARDS_TAB].map((t) => cardsShownOn(layout, t))).toEqual([
      false,
      false,
      false,
      true,
    ]);
    // The derived tab has no blocks of its own; the others keep theirs.
    expect(ownBlocks(p, layout, CARDS_TAB)).toEqual([]);
    expect(ownBlocks(p, layout, null).map((b) => b.id)).toEqual([BOARD]);
    expect(movableTabs(layout)).toEqual([TODO, NOTES, CARDS_TAB]);
  });

  it('shows a frozen block on every tab, above the tab’s own, and not among its tab’s blocks', () => {
    const p = pageOf([
      block(BOARD, 'board', 'zt', { frozen: true }),
      block(id(0xb2), 'text', 'zz', {}),
      ...ORGANIZATION.slice(1, 4),
      block(id(0xc3), 'row', 'a', { title: 'Shelf', frozen: true }, TODO),
      // A tab is never frozen (it is the tab bar's).
      block(id(0xa3), 'tab', 'm', { name: 'Odd', frozen: true }),
    ]);
    const layout = tabLayout(p);
    expect(layout.frozen.map((b) => b.id)).toEqual([BOARD, id(0xc3)]);
    expect(ownBlocks(p, layout, null).map((b) => b.id)).toEqual([id(0xb2)]);
    expect(ownBlocks(p, layout, TODO).map((b) => b.id)).toEqual([id(0xc1)]);
    expect(isFrozen(p.byId.get(id(0xa3))!)).toBe(false);
  });

  it('cards_place: every tab, or under the first tab, and no derived tab then', () => {
    const every = pageOf([pageRow({ cards_place: 'every' }), ...ORGANIZATION]);
    const layout = tabLayout(every);
    expect(names(every)).toEqual([null, TODO, NOTES]);
    expect(layout.cardsTab).toBeNull();
    expect([null, TODO, NOTES].every((t) => cardsShownOn(layout, t))).toBe(true);

    const first = pageOf([pageRow({ cards_place: 'first' }), ...ORGANIZATION]);
    expect([null, TODO, NOTES].map((t) => cardsShownOn(tabLayout(first), t))).toEqual([
      true,
      false,
      false,
    ]);
    // An unknown value reads as the default: a tab of their own.
    const odd = pageOf([pageRow({ cards_place: 'sideways' }), ...ORGANIZATION]);
    expect(names(odd).at(-1)).toBe(CARDS_TAB);
  });

  it('a Cards tab block holds the cards where the user put it; a second one is an ordinary tab', () => {
    const pins = id(0xa4);
    const twin = id(0xa5);
    const p = pageOf([
      ...ORGANIZATION,
      block(pins, 'tab', 'G', { cards: true, name: 'Pins' }),
      block(twin, 'tab', 'z', { cards: true }),
    ]);
    const layout = tabLayout(p);
    expect(names(p)).toEqual([null, pins, TODO, NOTES, twin]);
    expect(layout.cardsTab).toBe(pins);
    expect(layout.order.filter((e) => e.cards).map((e) => e.id)).toEqual([pins]);
    // Picked while derived, the tab is its block's once written.
    expect(shownTabIn(p, layout, CARDS_TAB)).toBe(pins);
    expect(shownTabIn(p, layout, 'gone')).toBeNull();
  });

  it('hides an empty Cards tab while the cards are elsewhere, and shows one that holds blocks', () => {
    const pins = id(0xa4);
    const rows = [...ORGANIZATION, block(pins, 'tab', 'z', { cards: true, name: 'Pins' })];
    const empty = pageOf([pageRow({ cards_place: 'every' }), ...rows]);
    expect(names(empty)).toEqual([null, TODO, NOTES]);
    // Picked, then hidden: the page's first tab shows.
    expect(shownTabIn(empty, tabLayout(empty), pins)).toBeNull();
    const held = pageOf([
      pageRow({ cards_place: 'first' }),
      ...rows,
      block(id(0xc9), 'text', 'a', {}, pins),
    ]);
    expect(names(held)).toEqual([null, TODO, NOTES, pins]);
    expect(tabLayout(held).order.at(-1)?.cards).toBe(false);
    // Only a hidden Cards tab under a body: no tab bar at all.
    const alone = pageOf([
      pageRow({ cards_place: 'every' }),
      ORGANIZATION[0],
      block(pins, 'tab', 'z', { cards: true }),
    ]);
    expect(tabLayout(alone).tabbed).toBe(false);
  });
});

// -- through the editor ---------------------------------------------------------------------------

let ids = 0;
const newId = () =>
  `01920000-0000-7000-8000-${(0xd00 + (ids += 1)).toString(16).padStart(12, '0')}`;

async function harness(blocks: Row[]) {
  const { account } = await offlineAccount(USER);
  await seed(account, [
    { entity: 'collections', row: { id: C, name: 'Organization', deleted_at: null } },
    ...ITEMS.map((i) => ({ entity: 'items', row: item(i) })),
    ...blocks.map((row) => ({ entity: 'page_blocks', row: { ...row, field_versions: {} } })),
  ]);
  let current = pageOf([]);
  const refresh = async () => {
    current = pageOf(await account.store.rows('page_blocks'));
  };
  await refresh();
  const editor = new PageEditor(account, C, () => current, { newId });
  return {
    editor,
    page: () => current,
    layout: () => tabLayout(current, C),
    run: async <T>(fn: (e: PageEditor) => Promise<T>) => {
      const out = await fn(editor);
      await refresh();
      return out;
    },
  };
}

const tabNames = (p: Page) =>
  tabLayout(p).order.map((e) =>
    e.id === null ? 'Overview' : ((e.block?.props.name as string | undefined) ?? 'Cards'),
  );

describe('edits on the Cards tab', () => {
  it('renaming the derived tab writes its block, named, in one undo step', async () => {
    const h = await harness(ORGANIZATION);
    const tab = await h.run((e) =>
      e.transaction((tx) => writeCardsTab(tx, h.layout(), { name: 'Pins' })),
    );
    expect(tabNames(h.page())).toEqual(['Overview', 'To Do', 'Notes', 'Pins']);
    expect(h.layout().cardsTab).toBe(tab);
    expect(h.page().byId.get(tab)?.props).toEqual({ cards: true, name: 'Pins' });
    await h.run((e) => e.undo());
    expect(names(h.page())).toEqual([null, TODO, NOTES, CARDS_TAB]);
  });

  it('moves the derived tab first, and a tab past it: its block is written, one undo step', async () => {
    const h = await harness(ORGANIZATION);
    const cards = await h.run((e) =>
      e.transaction((tx) => moveTabTo(tx, h.layout(), CARDS_TAB, 0)),
    );
    expect(tabNames(h.page())).toEqual(['Overview', 'Cards', 'To Do', 'Notes']);
    expect(h.layout().cardsTab).toBe(cards);
    await h.run((e) => e.undo());
    expect(names(h.page())).toEqual([null, TODO, NOTES, CARDS_TAB]);

    // To Do moves past the derived tab (last): the tab is written there first.
    await h.run((e) => e.transaction((tx) => moveTabTo(tx, h.layout(), TODO, 2)));
    expect(tabNames(h.page())).toEqual(['Overview', 'Notes', 'Cards', 'To Do']);
    await h.run((e) => e.undo());
    expect(names(h.page())).toEqual([null, TODO, NOTES, CARDS_TAB]);

    // A move that keeps the derived tab last writes no block for it.
    await h.run((e) => e.transaction((tx) => moveTabTo(tx, h.layout(), TODO, 1)));
    expect(names(h.page())).toEqual([null, NOTES, TODO, CARDS_TAB]);
  });

  it('puts a block in the derived tab: its block first, then the block in it', async () => {
    const h = await harness(ORGANIZATION);
    await h.run((e) =>
      e.transaction((tx) => moveBlockToTab(tx, h.page(), h.layout(), BOARD, CARDS_TAB)),
    );
    const cards = h.layout().cardsBlock!;
    expect(cards.children.map((b) => b.id)).toEqual([BOARD]);
    // The body is empty now, so it is no tab; the Cards tab holds the board and the cards.
    expect(tabNames(h.page())).toEqual(['To Do', 'Notes', 'Cards']);
  });

  it('removing the Cards tab puts the cards under the first tab; its blocks go to the body', async () => {
    const h = await harness([
      ...ORGANIZATION,
      block(id(0xa4), 'tab', 'z', { cards: true, name: 'Pins' }),
      block(id(0xc9), 'text', 'a', {}, id(0xa4)),
    ]);
    await h.run((e) =>
      e.transaction((tx) => placeCards(tx, h.layout(), 'first', { remove: true })),
    );
    expect(tabNames(h.page())).toEqual(['Overview', 'To Do', 'Notes']);
    expect(h.page().blocks.map((b) => b.id)).toEqual([BOARD, id(0xc9)]);
    expect(cardsShownOn(h.layout(), null)).toBe(true);
    await h.run((e) => e.undo());
    expect(tabNames(h.page())).toEqual(['Overview', 'To Do', 'Notes', 'Pins']);
    expect(h.page().style.cardsPlace).toBe('tab');
  });

  it('back to a tab of their own, an empty Cards tab shows again with its name', async () => {
    const pins = id(0xa4);
    const h = await harness([
      pageRow({ cards_place: 'every' }),
      ...ORGANIZATION,
      block(pins, 'tab', 'G', { cards: true, name: 'Pins' }),
    ]);
    expect(tabNames(h.page())).toEqual(['Overview', 'To Do', 'Notes']);
    await h.run((e) => e.transaction((tx) => placeCards(tx, h.layout(), 'tab')));
    expect(tabNames(h.page())).toEqual(['Overview', 'Pins', 'To Do', 'Notes']);
    expect(h.layout().cardsTab).toBe(pins);
  });
});

describe('review fixes (2026-11-29)', () => {
  it('gives the Cards tab block an id every browser computes alike, so two offline writes are one row', async () => {
    const a = await harness(ORGANIZATION);
    const b = await harness(ORGANIZATION);
    const one = await a.run((e) =>
      e.transaction((tx) => writeCardsTab(tx, a.layout(), { name: 'Pins' })),
    );
    const two = await b.run((e) => e.transaction((tx) => moveTabTo(tx, b.layout(), CARDS_TAB, 0)));
    expect(one).toBe(cardsTabId(C));
    expect(two).toBe(one);
    // Undone (a tombstone there), it is written again under a new id: rows are not restored.
    await a.run((e) => e.undo());
    const again = await a.run((e) => e.transaction((tx) => writeCardsTab(tx, a.layout())));
    expect(again).not.toBe(one);
    expect(a.layout().cardsBlock?.id).toBe(again);
  });

  it('counts only one Cards tab: the computed id first; another flagged tab is ordinary', () => {
    const p = pageOf([
      ...ORGANIZATION,
      block(id(0xa7), 'tab', 'A', { cards: true, name: 'Old' }),
      block(cardsTabId(C), 'tab', 'z', { cards: true }),
    ]);
    const layout = tabLayout(p, C);
    expect(layout.cardsBlock?.id).toBe(cardsTabId(C));
    expect(layout.order.filter((e) => e.cards).map((e) => e.id)).toEqual([cardsTabId(C)]);
    // Without the computed one, the first flagged tab is it.
    expect(
      tabLayout(pageOf([...ORGANIZATION, block(id(0xa7), 'tab', 'A', { cards: true })]), C)
        .cardsBlock?.id,
    ).toBe(id(0xa7));
  });

  it('offers "Show on every tab" for the body’s and a tab’s own blocks only', () => {
    const p = pageOf([...ORGANIZATION, block(id(0xd1), 'node', 'a', {}, BOARD)]);
    expect(canFreeze(p, p.byId.get(BOARD)!)).toBe(true);
    expect(canFreeze(p, p.byId.get(id(0xc1))!)).toBe(true);
    expect(canFreeze(p, p.byId.get(TODO)!)).toBe(false);
    expect(canFreeze(p, p.byId.get(id(0xd1))!)).toBe(false);
  });

  it('a tab deleted with its blocks keeps the ones on every tab: they go to the body', async () => {
    const shelf = id(0xc3);
    const h = await harness([
      ...ORGANIZATION,
      block(shelf, 'row', 'a', { title: 'Shelf', frozen: true }, TODO),
    ]);
    await h.run((e) => e.transaction((tx) => deleteTab(tx, h.page(), TODO)));
    expect(h.page().byId.has(TODO)).toBe(false);
    expect(h.page().byId.has(id(0xc1))).toBe(false);
    expect(h.page().blocks.map((b) => b.id)).toEqual([BOARD, shelf]);
    expect(h.layout().frozen.map((b) => b.id)).toEqual([shelf]);
    // One undo step puts the tab back with both (written again under new ids: rows are not
    // restored, the editor's aliases).
    await h.run((e) => e.undo());
    const todo = h.page().tabs.find((t) => t.props.name === 'To Do')!;
    expect(todo.children.map((b) => b.kind).sort()).toEqual(['row', 'text']);
    expect(todo.children.some((b) => b.id === shelf)).toBe(true);
  });
});
