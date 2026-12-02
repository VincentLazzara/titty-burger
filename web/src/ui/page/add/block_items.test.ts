// vitest:block_items (a1-catalog, round 3; the user, 2026-12-01: "If we select add block, we expect
// all elements to be opened... Notion opens up this context options when we click add"). One block
// catalog behind "+" and "/" (theme 5 of docs/quality/2026-12-01-feedback.md: four catalogs had
// grown behind nine ways in, each in its own order):
// - each preset appears once, in its group, and Basic is the old rail's seven in the rail's order;
// - a row is named in a word or two, and only a tip of a few words explains it;
// - the "/" list is the "+" list plus Color, in the same order with the same labels;
// - a card is never offered without its collection (A1c: "Collection card" carried none), and
//   only once the page editor adds one (it refuses the kind today: "That can't go there");
// - names rank first: "h" finds Heading and "todo" finds To-do.
import { describe, expect, it } from 'vitest';
import { PageEditError, PageEditor } from '@/core/page/editor';
import { buildPage } from '@/core/page/model';
import { offlineAccount, seed } from '@/test/account';
import { slashItems } from '../editor/SlashMenu';
import { INSERT_PRESETS, insertPreset } from '../inspector/inserts';
import {
  blockItems,
  CARDS,
  cardRow,
  filterBlocks,
  insertOf,
  pageCollections,
  type BlockItem,
} from './blockItems';

const SUBS = [
  { id: 'c2', name: 'Cafés' },
  { id: 'c3', name: 'Bakeries' },
];
/** Every collection below the page: its subcollections and theirs. */
const BELOW = [SUBS[0], { id: 'c4', name: 'Pastry' }, SUBS[1]];

const ids = (items: readonly BlockItem[]) => items.map((i) => i.id);
/** The catalog with "Card ›", whether or not the menus offer it yet (CARDS). */
const withCards = () =>
  CARDS ? blockItems(SUBS, BELOW) : [...blockItems(SUBS, BELOW), cardRow(BELOW)!];

/** Whether the page editor adds a `collection` block for a collection under the page. */
async function editorAddsCards(): Promise<boolean> {
  const id = (n: number) => `01920000-0000-7000-8000-${(0xc00 + n).toString(16).padStart(12, '0')}`;
  const [home, kitchen] = [id(1), id(2)];
  const { account } = await offlineAccount(id(0));
  const collection = (cid: string, name: string, parent: string | null) => ({
    entity: 'collections',
    row: { id: cid, name, parent_id: parent, deleted_at: null, field_versions: {} },
  });
  await seed(account, [collection(home, 'Home', null), collection(kitchen, 'Kitchen', home)]);
  const page = buildPage({ collectionId: home, blocks: [], places: [], members: [] });
  let n = 10;
  const editor = new PageEditor(account, home, () => page, {
    seed: () => null,
    newId: () => id(n++),
  });
  try {
    await editor.addBlock('collection', { size: 'm', collection_id: kitchen });
    return true;
  } catch (error) {
    if (error instanceof PageEditError && error.code === 'wrong_kind') return false;
    throw error;
  }
}
const labels = (items: readonly BlockItem[], group: string) =>
  items.filter((i) => i.group === group).map((i) => i.label);

describe('the block catalog', () => {
  it('offers every preset once, in its groups, with Basic in the rail’s order', () => {
    const items = blockItems(SUBS, BELOW);
    const presets = items.map((i) => i.preset);
    expect(new Set(presets).size).toBe(presets.length);
    // All of them, but the card while the editor refuses it (CARDS).
    const every = INSERT_PRESETS.map((p) => p.id).filter((p) => CARDS || p !== 'collection');
    expect([...presets].sort()).toEqual(every.sort());
    for (const p of presets) expect(insertPreset(p!), p).not.toBeNull();
    expect([...new Set(items.map((i) => i.group))]).toEqual([
      'basic',
      'text',
      'lists',
      'rows',
      'dividers',
      'more',
    ]);
    // The dock's seven tiles (PageDock.tsx), top to bottom; the link list survives the rail.
    expect(items.filter((i) => i.group === 'basic').map((i) => i.preset)).toEqual([
      'text-body',
      'text-heading',
      'notebook',
      'row-row',
      'row-links',
      'divider-line',
      'board',
    ]);
    expect(insertPreset('row-links')).toMatchObject({ kind: 'row', props: { layout: 'links' } });
    expect(labels(items, 'basic')).toEqual([
      'Text',
      'Heading',
      'Notebook',
      'Row',
      'Links',
      'Divider',
      'Whiteboard',
    ]);
    expect(labels(items, 'text')).toEqual([
      'Title',
      'Subtitle',
      'Strong',
      'Caption',
      'Quote',
      'Callout',
    ]);
    expect(labels(items, 'lists')).toEqual(['To-do', 'Bullets', 'Numbers']);
    expect(labels(items, 'rows')).toEqual([
      'Two rows',
      'Gallery',
      'Bento',
      'Film',
      'Masonry',
      'List',
      'Pile',
    ]);
    expect(labels(items, 'dividers')).toEqual(['Dots', 'Wave', 'Ornament', 'Space']);
    expect(labels(items, 'more')).toEqual(['Tab', 'Subcollection', ...(CARDS ? ['Card'] : [])]);
  });

  it('names each row in a word or two, and explains only in a short tip', () => {
    const items = [...slashItems(SUBS, BELOW), ...(CARDS ? [] : [cardRow(BELOW)!])];
    for (const item of items) {
      expect(item.label.split(/\s+/).length, item.id).toBeLessThanOrEqual(2);
      // 12 characters, but for "Subcollection" (13): the app's own one-word noun for it.
      expect(item.label.length, item.id).toBeLessThanOrEqual(item.id === 'link' ? 13 : 12);
      expect(item.label, item.id).not.toMatch(/^page\.|\./);
      if (item.tip === undefined) continue;
      expect(item.tip.length, item.id).toBeLessThanOrEqual(60);
      expect(item.tip.split(/(?<=[.!?…])\s+/).length, item.id).toBe(1);
      expect(item.tip.split(/\s+/).length, item.id).toBeLessThanOrEqual(4);
      expect(item.tip, item.id).not.toMatch(/\.$|^page\./);
    }
    // The words that could mean two things are the ones with a tip; plain words have none.
    const tipped = new Set(items.filter((i) => i.tip).map((i) => i.id));
    for (const id of ['notebook', 'row-row', 'row-links', 'board', 'row-film', 'collection'])
      expect(tipped.has(id), id).toBe(true);
    for (const id of ['text-body', 'text-heading', 'text-title', 'divider-dots', 'tab'])
      expect(tipped.has(id), id).toBe(false);
    // A text style shows its Markdown key, as typing it does the same.
    const kbd = (id: string) => items.find((i) => i.id === id)?.kbd;
    expect([kbd('text-heading'), kbd('text-title'), kbd('text-todo'), kbd('divider-line')]).toEqual(
      ['###', '#', '[]', '---'],
    );
    expect(kbd('notebook')).toBeUndefined();
  });

  it('is the "+" list plus Color for "/", in the same order with the same labels', () => {
    const plus = blockItems(SUBS, BELOW);
    const slash = slashItems(SUBS, BELOW);
    const rows = (xs: readonly BlockItem[]) => xs.map((i) => [i.id, i.group, i.label, i.tip]);
    expect(rows(slash.slice(0, plus.length))).toEqual(rows(plus));
    const colors = slash.slice(plus.length);
    expect(new Set(colors.map((i) => i.group))).toEqual(new Set(['color']));
    expect(colors.map((i) => i.label)).toEqual([
      'Default',
      'Gray',
      'Brown',
      'Orange',
      'Yellow',
      'Green',
      'Teal',
      'Blue',
      'Indigo',
      'Purple',
      'Pink',
      'Red',
    ]);
    // A page with no subcollections: the same, without Subcollection and Card.
    expect(ids(slashItems([]).slice(0, blockItems([]).length))).toEqual(ids(blockItems([])));
  });

  it('offers Card exactly when the page editor can add a card (A1c)', async () => {
    // The editor refuses a `collection` block today (core/page/editor.ts ADDABLE), so a card pick
    // said "That can't go there". When it takes the kind, this fails: turn CARDS on.
    expect(CARDS).toBe(await editorAddsCards());
    expect(blockItems(SUBS, BELOW).some((i) => i.id === 'collection')).toBe(CARDS);
  });

  it('offers a card only with a chosen collection, and no names without subcollections (A1c)', () => {
    const none = blockItems([], []);
    expect(none.some((i) => i.preset === 'link' || i.preset === 'collection')).toBe(false);
    expect(none.at(-1)?.id).toBe('tab');
    expect(ids(blockItems(SUBS, []).filter((i) => i.group === 'more'))).toEqual(['tab', 'link']);
    expect(cardRow([])).toBeNull();

    const items = withCards();
    const card = items.find((i) => i.id === 'collection')!;
    const link = items.find((i) => i.id === 'link')!;
    // The rows open their names; only a name adds a block.
    expect(card.action).toEqual({ type: 'open' });
    expect(link.action).toEqual({ type: 'open' });
    expect(insertOf(card)).toBeNull();
    expect(insertOf(link)).toBeNull();
    expect(card.children!.map(insertOf)).toEqual(
      BELOW.map((c) => ({ preset: 'collection', props: { size: 'm', collection_id: c.id } })),
    );
    expect(link.children!.map(insertOf)).toEqual(
      SUBS.map((c) => ({ preset: 'link', props: { collection: c.id } })),
    );
    // Whatever can be picked, at either level: a card always names its collection.
    for (const item of [...items, ...items.flatMap((i) => i.children ?? [])]) {
      const add = insertOf(item);
      if (add?.preset === 'collection') expect(add.props?.collection_id, item.id).toBeTruthy();
    }
  });

  it('adds each pick as the preset it names; a text style is text in that style', () => {
    const items = blockItems(SUBS, BELOW);
    const add = (id: string) => insertOf(items.find((i) => i.id === id)!);
    expect(add('text-heading')).toEqual({ preset: 'text-heading' });
    expect(add('notebook')).toEqual({ preset: 'notebook' });
    expect(add('row-links')).toEqual({ preset: 'row-links' });
    expect(add('divider-wave')).toEqual({ preset: 'divider-wave' });
    expect(insertOf(slashItems([]).find((i) => i.id === 'color-red')!)).toBeNull();
  });

  it('ranks names first: "h" gives Heading, "todo" gives To-do', () => {
    const items = slashItems(SUBS, BELOW);
    const first = (q: string) => filterBlocks(items, q)[0]?.id;
    expect(first('h')).toBe('text-heading');
    expect(first('todo')).toBe('text-todo');
    expect(first('note')).toBe('notebook');
    expect(first('gal')).toBe('row-grid');
    expect(first('wave')).toBe('divider-wave');
    expect(first('h1')).toBe('text-title');
    expect(ids(filterBlocks(items, 'check'))).toContain('text-todo');
    expect(filterBlocks(items, 'zzzz')).toEqual([]);
    expect(filterBlocks(items, '')).toHaveLength(items.length);
  });

  it('lists a row’s names after its word, and finds a name typed straight away', () => {
    const items = withCards();
    expect(filterBlocks(items, 'subcollection ').map((i) => i.label)).toEqual([
      'Cafés',
      'Bakeries',
    ]);
    expect(ids(filterBlocks(items, 'Subcollection ba'))).toEqual(['link-c3']);
    expect(ids(filterBlocks(items, 'card '))).toEqual(['card-c2', 'card-c4', 'card-c3']);
    // Without the space it is the row itself; a name is found with its level as its tag.
    expect(filterBlocks(items, 'card')[0].id).toBe('collection');
    expect(filterBlocks(items, 'caf').map((i) => [i.id, i.tag])).toEqual([
      ['link-c2', 'Subcollection'],
      ['card-c2', 'Card'],
    ]);
  });

  it('reads the page’s subcollections and every collection below it', () => {
    const tree: Record<string, { id: string; name: string }[]> = {
      root: [
        { id: 'a', name: 'Alfama' },
        { id: 'b', name: 'Belém' },
      ],
      a: [{ id: 'a1', name: 'Tiles' }],
    };
    const index = { children: (id: string | null) => tree[id ?? ''] ?? [] };
    expect(pageCollections(index, 'root')).toEqual({
      subs: tree.root,
      below: [tree.root[0], tree.a[0], tree.root[1]],
    });
    // A loop in what it is handed ends rather than spins.
    const loop = { children: () => [{ id: 'x', name: 'X' }] };
    expect(pageCollections(loop, 'root').below).toEqual([{ id: 'x', name: 'X' }]);
  });
});
