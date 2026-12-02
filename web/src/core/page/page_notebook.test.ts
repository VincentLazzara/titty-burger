// vitest:page_notebook (the user, 2026-11-29: "Why cant we have notebooks / GROUPED notes ... Have
// pages. Name pages. Add images ... This should be wrapped in a block"): a notebook block holds
// named pages, each one note item of the collection placed in the block (a row whose layout is
// `notebook`), so its pages keep their order, never show again in "Everything else" and an
// item that is not a note placed there does; adding, deleting and reordering pages and moving
// loose text blocks into a page are each one undo step, and the text keeps its styles as Markdown.
import { describe, expect, it } from 'vitest';
import type { Account } from '@saver/extension/sync/engine';
import type { Row } from '@saver/extension/sync/merge';
import { offlineAccount, seed } from '../../test/account';
import { Organizer } from '../organize';
import { PageEditor } from './editor';
import { placeId } from './ids';
import { buildPage, type Page } from './model';
import {
  addPage,
  deletePage,
  insertNotebook,
  isNotebook,
  movePage,
  moveTextIntoNotebook,
  notebookPages,
  pageName,
  renamePage,
  textBlocksMarkdown,
  textRunAround,
  undoDeletePage,
  type NotebookDeps,
} from './notebook';

const USER = '01920000-0000-7000-8000-00000000000f';
const C = '01920000-0000-7000-8000-0000000000c1';
const IMG = '01920000-0000-7000-8000-000000000110';
const NOTE = '01920000-0000-7000-8000-000000000120';

let ids = 0;
const newId = () =>
  `01920000-0000-7000-8000-${(0xb00 + (ids += 1)).toString(16).padStart(12, '0')}`;

interface Harness {
  account: Account;
  editor: PageEditor;
  deps: NotebookDeps;
  page(): Page;
  refresh(): Promise<void>;
  item(id: string): Promise<Row | null>;
}

/** The collection's live members, newest first, as the library hands them to the page. */
async function members(account: Account): Promise<Row[]> {
  const inC = new Set(
    (await account.store.rows('item_collections'))
      .filter((r) => r.deleted_at == null && r.collection_id === C)
      .map((r) => r.item_id as string),
  );
  return (await account.store.rows('items'))
    .filter((i) => i.deleted_at == null && inC.has(i.id))
    .sort((a, b) => (a.id < b.id ? 1 : -1));
}

async function harness(): Promise<Harness> {
  const { account } = await offlineAccount(USER);
  const item = (id: string, type: string): Row => ({
    id,
    type,
    deleted_at: null,
    purged_at: null,
    field_versions: {},
  });
  const add = (itemId: string): Row => ({
    id: newId(),
    item_id: itemId,
    collection_id: C,
    deleted_at: null,
    field_versions: {},
  });
  await seed(account, [
    { entity: 'collections', row: { id: C, name: 'Trip', deleted_at: null, field_versions: {} } },
    { entity: 'items', row: item(IMG, 'image') },
    { entity: 'items', row: { ...item(NOTE, 'note'), title: 'Loose', body_md: 'Hi' } },
    { entity: 'item_collections', row: add(IMG) },
    { entity: 'item_collections', row: add(NOTE) },
  ]);
  let current = buildPage({ collectionId: C, blocks: [], places: [], members: [] });
  const refresh = async () => {
    current = buildPage({
      collectionId: C,
      blocks: await account.store.rows('page_blocks'),
      places: await account.store.rows('collection_places'),
      members: await members(account),
    });
  };
  await refresh();
  const editor = new PageEditor(account, C, () => current, { newId });
  const deps: NotebookDeps = {
    editor,
    account,
    organize: new Organizer(account),
    collectionId: C,
    newId,
    page: () => current,
    settle: refresh,
  };
  return {
    account,
    editor,
    deps,
    page: () => current,
    refresh,
    item: (id) => account.store.row('items', id),
  };
}

const pageIds = (h: Harness, notebook: string) =>
  notebookPages(h.page(), notebook).map((r) => r.id);
const restIds = (h: Harness) => h.page().rest.map((r) => r.id);

async function undo(h: Harness) {
  expect(await h.editor.undo()).toBe(true);
  await h.refresh();
}

async function redo(h: Harness) {
  expect(await h.editor.redo()).toBe(true);
  await h.refresh();
}

describe('a notebook', () => {
  it('is a block with a first page: a note of the collection, named, in the block', async () => {
    const h = await harness();
    const { blockId, pageId } = await insertNotebook(h.deps, { index: 0 }, { title: 'Ideas' });
    const block = h.page().byId.get(blockId)!;
    expect(block.kind).toBe('row');
    expect(isNotebook(block)).toBe(true);
    expect(pageIds(h, blockId)).toEqual([pageId]);
    const note = (await h.item(pageId))!;
    expect(note.type).toBe('note');
    expect(note.title).toBe('Ideas');
    expect(note.body_md).toBe('');
    // A page is not also a loose card; the other members are.
    expect(restIds(h)).not.toContain(pageId);
    expect(restIds(h).sort()).toEqual([IMG, NOTE].sort());
    // The block's place on the page and the item's place in the block.
    expect((await h.account.store.row('collection_places', placeId(C, pageId)))?.block_id).toBe(
      blockId,
    );
  });

  it('undoes as one step: the block goes and its page goes to Trash; redo brings both', async () => {
    const h = await harness();
    const { blockId, pageId } = await insertNotebook(h.deps, { index: 0 }, { title: 'Ideas' });
    await undo(h);
    expect(h.page().byId.has(blockId)).toBe(false);
    expect((await h.item(pageId))?.deleted_at).not.toBeNull();
    expect(h.editor.canUndo).toBe(false);
    await redo(h);
    const back = h.page().blocks.find(isNotebook)!;
    expect((await h.item(pageId))?.deleted_at).toBeNull();
    expect(pageIds(h, back.id)).toEqual([pageId]);
  });

  it('adds pages where asked, renames, reorders and deletes them with undo', async () => {
    const h = await harness();
    const { blockId, pageId: first } = await insertNotebook(h.deps, {}, { title: 'One' });
    const third = await addPage(h.deps, blockId, { title: 'Three' });
    const second = await addPage(h.deps, blockId, { title: 'Two' }, 1);
    expect(pageIds(h, blockId)).toEqual([first, second, third]);

    await renamePage(h.deps, second, '  Second  ');
    expect((await h.item(second))?.title).toBe('Second');
    await renamePage(h.deps, second, '   ');
    expect((await h.item(second))?.title).toBeNull();

    await movePage(h.deps, blockId, third, 0);
    expect(pageIds(h, blockId)).toEqual([third, first, second]);
    await undo(h);
    expect(pageIds(h, blockId)).toEqual([first, second, third]);

    await deletePage(h.deps, second);
    expect(pageIds(h, blockId)).toEqual([first, third]);
    expect((await h.item(second))?.deleted_at).not.toBeNull();
    // A deleted page is in Trash, never a loose card.
    expect(restIds(h)).not.toContain(second);
    await undo(h);
    expect(pageIds(h, blockId)).toEqual([first, second, third]);
    expect((await h.item(second))?.deleted_at).toBeNull();
  });

  it('undoes a page delete once, from the toast or ⌘Z, whichever comes first', async () => {
    const h = await harness();
    const { blockId, pageId: first } = await insertNotebook(h.deps, {}, { title: 'One' });
    const second = await addPage(h.deps, blockId, { title: 'Two' });

    // The toast's Undo: the page is back and the history has no step left for it.
    let tag = await deletePage(h.deps, second);
    expect(await undoDeletePage(h.deps, tag)).toBe(true);
    expect(pageIds(h, blockId)).toEqual([first, second]);
    expect(await undoDeletePage(h.deps, tag)).toBe(false);

    // ⌘Z first: the toast's Undo then does nothing.
    tag = await deletePage(h.deps, second);
    await undo(h);
    expect(pageIds(h, blockId)).toEqual([first, second]);
    expect(await undoDeletePage(h.deps, tag)).toBe(false);
    expect((await h.item(second))?.deleted_at).toBeNull();

    // An edit after the delete: the toast's Undo brings the page back and leaves that edit.
    tag = await deletePage(h.deps, second);
    await movePage(h.deps, blockId, first, 0);
    expect(await undoDeletePage(h.deps, tag)).toBe(true);
    expect((await h.item(second))?.deleted_at).toBeNull();
    expect(h.editor.canUndo).toBe(true);
  });

  it('shows only notes as pages: another item placed in it stays a loose card', async () => {
    const h = await harness();
    const { blockId, pageId } = await insertNotebook(h.deps, {}, {});
    await h.editor.moveItems([IMG, NOTE], { block: blockId, index: 1 }, [pageId]);
    await h.refresh();
    expect(pageIds(h, blockId)).toEqual([pageId, NOTE]);
    expect(restIds(h)).toEqual([IMG]);
    expect(h.page().rowOf.get(IMG)).toBeNull();
  });

  it('is never a smart row', async () => {
    const h = await harness();
    const { blockId } = await insertNotebook(h.deps, {}, {});
    await h.editor.updateBlock(blockId, { rule: ['type:image'] });
    const page = buildPage({
      collectionId: C,
      blocks: await h.account.store.rows('page_blocks'),
      places: await h.account.store.rows('collection_places'),
      members: await members(h.account),
      matchRule: () => true,
    });
    expect(page.smart.has(blockId)).toBe(false);
    expect(page.rest.map((r) => r.id)).toContain(IMG);
  });

  it('deleting the block returns its pages to the page as notes; undo puts them back', async () => {
    const h = await harness();
    const { blockId, pageId } = await insertNotebook(h.deps, {}, {});
    await h.editor.deleteBlock(blockId);
    await h.refresh();
    expect(restIds(h)).toContain(pageId);
    await undo(h);
    const back = h.page().blocks.find(isNotebook)!;
    expect(pageIds(h, back.id)).toEqual([pageId]);
  });
});

const para = (text: string, marks?: { type: string; attrs?: Record<string, unknown> }[]) => ({
  type: 'paragraph',
  content: [{ type: 'text', text, ...(marks ? { marks } : {}) }],
});

describe('a page’s name', () => {
  const note = (title: string | null, body: string) => ({ id: 'n', title, body_md: body }) as Row;
  it('is its title, else its first line without Markdown, else none', () => {
    expect(pageName(note('  Packing  list ', '# Other'))).toBe('Packing list');
    expect(pageName(note(null, '\n## Day **one** in [Lisbon](https://x.example)\nmore'))).toBe(
      'Day one in Lisbon',
    );
    expect(pageName(note(null, '- [ ] Buy socks'))).toBe('Buy socks');
    expect(pageName(note(null, '![Photo](saver-asset:x)\n---\nAfter'))).toBe('After');
    expect(pageName(note(null, 'x'.repeat(60)))).toBe(`${'x'.repeat(39)}…`);
    expect(pageName(note(null, ''))).toBeNull();
  });
});

describe('loose text moved into a notebook', () => {
  it('takes the run of text blocks around the one picked', () => {
    const b = (id: string, kind: string) => ({ id, kind }) as { id: string; kind: 'text' };
    const list = [b('a', 'text'), b('r', 'row'), b('c', 'text'), b('d', 'text'), b('e', 'divider')];
    expect(textRunAround(list, 'd').map((x) => x.id)).toEqual(['c', 'd']);
    expect(textRunAround(list, 'a').map((x) => x.id)).toEqual(['a']);
    expect(textRunAround(list, 'r')).toEqual([]);
  });

  it('writes the blocks as one Markdown document', () => {
    const text = (style: string | null, doc: unknown, extra: Record<string, unknown> = {}) => ({
      kind: 'text' as const,
      props: { ...(style ? { style } : {}), doc, ...extra },
    });
    const md = textBlocksMarkdown([
      text('title', para('Trip plan')),
      text(null, {
        type: 'paragraph',
        content: [
          { type: 'text', text: 'Pack ' },
          { type: 'text', text: 'light', marks: [{ type: 'bold' }] },
          { type: 'text', text: ' and ' },
          { type: 'text', text: 'early', marks: [{ type: 'italic' }, { type: 'highlight' }] },
        ],
      }),
      text(null, { type: 'paragraph', content: [] }),
      text('heading', para('Bring')),
      text('bullet', para('Socks')),
      text('bullet', para('Map', [{ type: 'link', attrs: { href: 'https://maps.example' } }])),
      text('todo', para('Book train'), { checked: true }),
      text('todo', para('Pay')),
      text('number', para('Wake')),
      text('number', para('Go')),
      text('quote', para('Go slow')),
      text('callout', para('Passport!'), { emoji: '🛂' }),
      { kind: 'divider' as const, props: {} },
      text('caption', para('Last updated Monday')),
    ]);
    expect(md).toBe(
      [
        '# Trip plan',
        '',
        'Pack **light** and _early_',
        '',
        '### Bring',
        '',
        '- Socks',
        '- [Map](https://maps.example)',
        // Lists need no blank line between them (SaverCore's NoteStyling reads them so).
        '- [x] Book train',
        '- [ ] Pay',
        '1. Wake',
        '2. Go',
        '',
        '> Go slow',
        '',
        '> 🛂 Passport!',
        '',
        '---',
        '',
        '_Last updated Monday_',
      ].join('\n'),
    );
  });

  it('nests list items by their indent', () => {
    const item = (style: string, text: string, indent?: number) => ({
      kind: 'text' as const,
      props: { style, doc: para(text), ...(indent ? { indent } : {}) },
    });
    expect(
      textBlocksMarkdown([
        item('bullet', 'Pack'),
        item('bullet', 'Socks', 1),
        item('number', 'Wool', 2),
        item('bullet', 'Charger', 1),
        item('bullet', 'Go'),
        item('bullet', 'Too deep', 3),
      ]),
    ).toBe(
      ['- Pack', '  - Socks', '    1. Wool', '  - Charger', '- Go', '  - Too deep'].join('\n'),
    );
  });

  it('becomes a new page in a new notebook where the text was, in one undo step', async () => {
    const h = await harness();
    const colored = {
      type: 'paragraph',
      content: [
        { type: 'text', text: 'two', marks: [{ type: 'textStyle', attrs: { color: '#c00' } }] },
        { type: 'text', text: '!', marks: [{ type: 'highlight', attrs: { color: '#ff0' } }] },
      ],
    };
    const a = await h.editor.addBlock('text', { style: 'title', doc: para('Plan') });
    const b = await h.editor.addBlock('text', { style: 'bullet', doc: para('one') });
    const c = await h.editor.addBlock('text', { style: 'bullet', doc: colored, color: 'rose' });
    const keep = await h.editor.addBlock('divider', {});
    await h.refresh();
    const before = h.page().blocks.map((x) => ({ kind: x.kind, key: x.key, props: x.props }));
    const { blockId, pageId } = await moveTextIntoNotebook(h.deps, [b, a, c]);
    expect(h.page().blocks.map((x) => x.id)).toEqual([blockId, keep]);
    expect(pageIds(h, blockId)).toEqual([pageId]);
    const note = (await h.item(pageId))!;
    // The heading names the page and is not its first line too; colors have no Markdown.
    expect(note.title).toBe('Plan');
    expect(note.body_md).toBe('- one\n- two!');

    // One ⌘Z: the lines come back exactly (order, styles, text, colors), the notebook goes and
    // the page is in Trash. Redo does it all again.
    await undo(h);
    expect(h.page().blocks.map((x) => ({ kind: x.kind, key: x.key, props: x.props }))).toEqual(
      before,
    );
    expect(h.page().blocks.some(isNotebook)).toBe(false);
    expect((await h.item(pageId))?.deleted_at).not.toBeNull();
    await redo(h);
    const back = h.page().blocks.find(isNotebook)!;
    expect(h.page().blocks.map((x) => x.kind)).toEqual(['row', 'divider']);
    expect(pageIds(h, back.id)).toEqual([pageId]);
    expect((await h.item(pageId))?.deleted_at).toBeNull();
  });

  describe('in sections (the user, 2026-11-29: named pages)', () => {
    const bold = (text: string) => ({
      type: 'paragraph',
      content: [{ type: 'text', text, marks: [{ type: 'bold' }] }],
    });
    const empty = { type: 'paragraph', content: [] };
    type Line = [style: string | null, doc: unknown];
    /** A tab named Notes holding `lines`, as the user's real Notes tab does. */
    async function tabWith(h: Harness, lines: Line[]) {
      const tab = await h.editor.addBlock('tab', { name: 'Notes' });
      await h.refresh();
      const ids: string[] = [];
      for (const [style, doc] of lines) {
        ids.push(
          await h.editor.addBlock('text', { ...(style ? { style } : {}), doc }, { parent: tab }),
        );
        await h.refresh();
      }
      return { tab, ids };
    }
    const names = async (h: Harness, ids: string[]) =>
      Promise.all(ids.map(async (id) => (await h.item(id))?.title ?? null));
    const bodies = async (h: Harness, ids: string[]) =>
      Promise.all(ids.map(async (id) => (await h.item(id))?.body_md ?? null));

    it('makes a page per section, named by its bold label, in one undo step', async () => {
      const h = await harness();
      const { tab, ids } = await tabWith(h, [
        [null, bold('Mia')],
        ['bullet', para('Twist dispenser')],
        ['bullet', para('Bag with her name')],
        [null, empty],
        [null, bold('Rags & Laundry')],
        ['bullet', para('Clean and dirty are mixed')],
        [null, empty],
        ['heading', para('Pantry')],
        ['bullet', para('Two systems')],
      ]);
      const before = h
        .page()
        .byId.get(tab)!
        .children.map((b) => b.props);
      const out = await moveTextIntoNotebook(h.deps, [ids[2]].concat(ids));
      expect(out.pageIds).toHaveLength(3);
      expect(pageIds(h, out.blockId)).toEqual(out.pageIds);
      expect(await names(h, out.pageIds)).toEqual(['Mia', 'Rags & Laundry', 'Pantry']);
      expect(await bodies(h, out.pageIds)).toEqual([
        '- Twist dispenser\n- Bag with her name',
        '- Clean and dirty are mixed',
        '- Two systems',
      ]);
      expect(
        h
          .page()
          .byId.get(tab)!
          .children.map((b) => b.kind),
      ).toEqual(['row']);

      await undo(h);
      expect(
        h
          .page()
          .byId.get(tab)!
          .children.map((b) => b.props),
      ).toEqual(before);
      for (const id of out.pageIds) expect((await h.item(id))?.deleted_at).not.toBeNull();
    });

    it('puts what comes before the first label on a page named after the tab', async () => {
      const h = await harness();
      const { ids } = await tabWith(h, [
        [null, para('Loose thought')],
        [null, bold('Closet')],
        ['bullet', para('Shelves')],
        [null, bold('Desk')],
        ['todo', para('Cable tray')],
      ]);
      const out = await moveTextIntoNotebook(h.deps, ids);
      expect(await names(h, out.pageIds)).toEqual(['Notes', 'Closet', 'Desk']);
      expect(await bodies(h, out.pageIds)).toEqual([
        'Loose thought',
        '- Shelves',
        '- [ ] Cable tray',
      ]);
    });

    it('keeps one page for none or one label: named by it, else by the tab', async () => {
      const h = await harness();
      const { ids } = await tabWith(h, [
        // Not labels: a long bold line, a bold line before a paragraph, a half-bold line,
        // a bold line written as a list marker.
        [null, bold('x'.repeat(61))],
        ['bullet', para('a')],
        [null, bold('Before a paragraph')],
        [null, para('not a list')],
        [
          null,
          {
            type: 'paragraph',
            content: [
              { type: 'text', text: 'Half', marks: [{ type: 'bold' }] },
              { type: 'text', text: ' bold' },
            ],
          },
        ],
        ['bullet', para('b')],
        [null, bold('- Marker')],
        ['bullet', para('c')],
      ]);
      const out = await moveTextIntoNotebook(h.deps, ids);
      expect(out.pageIds).toHaveLength(1);
      expect(await names(h, out.pageIds)).toEqual(['Notes']);

      const one = await tabWith(h, [
        [null, bold('Only one')],
        ['bullet', para('item')],
      ]);
      const single = await moveTextIntoNotebook(h.deps, one.ids);
      expect(await names(h, single.pageIds)).toEqual(['Only one']);
      expect(await bodies(h, single.pageIds)).toEqual(['- item']);
    });
  });

  it('can join an existing notebook as its last page', async () => {
    const h = await harness();
    const { blockId, pageId } = await insertNotebook(h.deps, {}, { title: 'First' });
    const t = await h.editor.addBlock('text', { doc: para('Later') });
    await h.refresh();
    const out = await moveTextIntoNotebook(h.deps, [t], blockId);
    expect(out.blockId).toBe(blockId);
    expect(pageIds(h, blockId)).toEqual([pageId, out.pageId]);
    expect((await h.item(out.pageId))?.body_md).toBe('Later');
    expect(h.page().byId.has(t)).toBe(false);
  });
});
