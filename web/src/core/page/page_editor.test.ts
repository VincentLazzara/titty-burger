// vitest:page_editor (WP-10.14, ADR-0013 §3): every editor operation's writes through the
// Account API, keys from the order shown (not every live row), renumbering on ties and long keys,
// undo and redo of every operation, and the first edit seeding the browser's old local style.
import Dexie from 'dexie';
import { describe, expect, it } from 'vitest';
import type { Account } from '@saver/extension/sync/engine';
import type { Row } from '@saver/extension/sync/merge';
import { offlineAccount, seed } from '../../test/account';
import { between, compareKeys, spread } from '../sortKey';
import {
  PageEditor,
  PageEditError,
  assignKeys,
  docLength,
  joinDocs,
  type PageSeed,
} from './editor';
import { nodeId, nodesToElements, type BoardElement } from './board';
import { overlay } from '@saver/extension/sync/merge';
import { jsonbBytes } from './jsonb';
import { pageBlockId, placeId } from './ids';
import { buildPage, type Page } from './model';

const USER = '01920000-0000-7000-8000-00000000000f';
const C = '01920000-0000-7000-8000-0000000000c1';
const P = pageBlockId(C);
const I = Array.from({ length: 8 }, (_, n) => `01920000-0000-7000-8000-0000000001${n}0`);

interface Recorded {
  op: 'write' | 'delete';
  entity: string;
  id: string;
  fields?: Record<string, unknown>;
}

interface Harness {
  account: Account;
  editor: PageEditor;
  page: () => Page;
  /** The writes since the last take. */
  take: () => Recorded[];
  refresh: () => Promise<void>;
  /** Runs an editor call and rebuilds the page as the UI would. */
  run: <T>(fn: (e: PageEditor) => Promise<T>) => Promise<T>;
  row: (entity: string, id: string) => Promise<Row | null>;
}

const item = (id: string): Row => ({
  id,
  type: 'image',
  deleted_at: null,
  purged_at: null,
  field_versions: {},
});

let ids = 0;
const newId = () =>
  `01920000-0000-7000-8000-${(0xa00 + (ids += 1)).toString(16).padStart(12, '0')}`;

async function harness(
  opts: { seed?: PageSeed | null; members?: string[]; rows?: { entity: string; row: Row }[] } = {},
): Promise<Harness> {
  const { account } = await offlineAccount(USER);
  const members = (opts.members ?? I.slice(0, 6)).map(item);
  await seed(account, [
    { entity: 'collections', row: { id: C, name: 'Trip', deleted_at: null, field_versions: {} } },
    ...members.map((row) => ({ entity: 'items', row })),
    ...(opts.rows ?? []),
  ]);
  let log: Recorded[] = [];
  const write = account.write.bind(account);
  const del = account.delete.bind(account);
  account.write = (entity, id, fields) => {
    log.push({ op: 'write', entity, id, fields: structuredClone(fields) });
    return write(entity, id, fields);
  };
  account.delete = (entity, id) => {
    log.push({ op: 'delete', entity, id });
    return del(entity, id);
  };
  let current: Page = buildPage({ collectionId: C, blocks: [], places: [], members });
  const refresh = async () => {
    current = buildPage({
      collectionId: C,
      blocks: await account.store.rows('page_blocks'),
      places: await account.store.rows('collection_places'),
      members,
    });
  };
  await refresh();
  const editor = new PageEditor(account, C, () => current, {
    seed: () => opts.seed ?? null,
    newId,
  });
  const run = async <T>(fn: (e: PageEditor) => Promise<T>) => {
    const out = await fn(editor);
    await refresh();
    return out;
  };
  return {
    account,
    editor,
    page: () => current,
    take: () => {
      const out = log;
      log = [];
      return out;
    },
    refresh,
    run,
    row: (entity, id) => account.store.row(entity, id),
  };
}

/** A harness whose page block exists, with the writes so far taken. */
async function ready(opts: Parameters<typeof harness>[0] = {}): Promise<Harness> {
  const h = await harness(opts);
  await h.run((e) => e.ensurePage());
  h.take();
  return h;
}

const rowIds = (h: Harness, rowId: string | null) =>
  (rowId === null ? h.page().rest : (h.page().rows.get(rowId) ?? [])).map((r) => r.id);
const bodyIds = (h: Harness) => h.page().blocks.map((b) => b.id);

describe('the first edit', () => {
  it('creates the page block, seeded from the browser’s old local style', async () => {
    const h = await harness({
      seed: { cover: I[2].toUpperCase(), accent: '#BE185D', view: 'film', density: 3 },
    });
    const row = await h.run((e) => e.addBlock('divider', {}, { index: 0 }));
    const writes = h.take();
    expect(writes[0]).toEqual({
      op: 'write',
      entity: 'page_blocks',
      id: P,
      fields: {
        collection_id: C,
        parent_id: null,
        kind: 'page',
        sort_key: null,
        block_props: { cover: I[2], accent: '#be185d', rest_layout: 'film', rest_size: 3 },
      },
    });
    expect(writes[1]).toMatchObject({ op: 'write', id: row });
    expect(h.page().style).toMatchObject({ cover: I[2], accent: '#be185d', restLayout: 'film' });
    // Later edits do not write the page block again, and undo keeps the seed.
    await h.run((e) => e.addBlock('divider', {}, {}));
    expect(h.take().map((w) => w.id)).not.toContain(P);
    await h.run((e) => e.undo());
    await h.run((e) => e.undo());
    expect(h.page().style.restLayout).toBe('film');
    expect(h.page().blocks).toEqual([]);
  });

  it('seeds only what is valid, and nothing for a timeline view', async () => {
    const h = await harness({ seed: { cover: 'not-an-id', accent: 'red', view: 'timeline' } });
    await h.run((e) => e.ensurePage());
    expect(h.take()).toEqual([
      {
        op: 'write',
        entity: 'page_blocks',
        id: P,
        fields: {
          collection_id: C,
          parent_id: null,
          kind: 'page',
          sort_key: null,
          block_props: {},
        },
      },
    ]);
  });

  it('seeds with versions that lose to any style the user chose, here or in another browser', async () => {
    // The review's case: browser A made the page block and chose a red accent; this browser had
    // not pulled it yet and seeds its old local blue on its first edit, later than A's choice.
    const h = await harness({ seed: { accent: '#1d4ed8', cover: I[2] } });
    await h.run((e) => e.addBlock('divider', {}, { index: 0 }));
    const [op] = await h.account.store.outboxFor('page_blocks', P);
    const versions = op.change.versions as Record<string, string>;
    for (const key of ['block_props.accent', 'block_props.cover']) {
      expect(versions[key]).toMatch(/^0{15}:0{5}:[0-9a-f-]{36}$/);
    }
    // The create fields keep their own version.
    expect(versions.kind > versions['block_props.accent']).toBe(true);
    // Here: the seed shows until something else is chosen.
    expect(h.page().style.accent).toBe('#1d4ed8');
    // The other browser's explicit choice, made earlier, wins over the seed (the server and a
    // pull merge with the same rule); a key nobody chose takes the seed.
    const fromA: Row = {
      id: P,
      collection_id: C,
      parent_id: null,
      kind: 'page',
      sort_key: null,
      block_props: { accent: '#b91c1c' },
      deleted_at: null,
      field_versions: {
        kind: '000000000000001:00000:a',
        'block_props.accent': '000000000000002:00000:a',
      },
    };
    expect(overlay(fromA, op.change, '2026-11-07T00:00:00Z').block_props).toEqual({
      accent: '#b91c1c',
      cover: I[2],
    });
    // A style chosen here later wins over the seed.
    await h.run((e) => e.setStyle({ accent: '#0f766e' }));
    expect(h.page().style.accent).toBe('#0f766e');
    const row = await h.row('page_blocks', P);
    expect(row!.field_versions!['block_props.accent'] > versions['block_props.accent']).toBe(true);
  });

  it('leaves a page block another browser made as it is', async () => {
    const h = await harness({
      seed: { accent: '#be185d' },
      rows: [
        {
          entity: 'page_blocks',
          row: {
            id: P,
            collection_id: C,
            parent_id: null,
            kind: 'page',
            sort_key: null,
            block_props: { accent: '#0f766e' },
            deleted_at: null,
            field_versions: {},
          },
        },
      ],
    });
    await h.run((e) => e.setStyle({ wide: true }));
    expect(h.take()).toEqual([
      { op: 'write', entity: 'page_blocks', id: P, fields: { block_props: { wide: true } } },
    ]);
    expect(h.page().style.accent).toBe('#0f766e');
  });
});

describe('style', () => {
  it('writes only valid, changed keys; null clears one', async () => {
    const h = await ready();
    await h.run((e) => e.setStyle({ font: 'serif', wide: true, separator: 'zigzag', bogus: 1 }));
    expect(h.take()).toEqual([
      {
        op: 'write',
        entity: 'page_blocks',
        id: P,
        fields: { block_props: { font: 'serif', wide: true } },
      },
    ]);
    await h.run((e) => e.setStyle({ font: 'serif', wide: null }));
    expect(h.take()).toEqual([
      { op: 'write', entity: 'page_blocks', id: P, fields: { block_props: { wide: null } } },
    ]);
    await h.run((e) => e.setStyle({ font: 'serif' }));
    expect(h.take()).toEqual([]);
    expect(h.editor.canUndo).toBe(true);
  });

  it('undoes to the previous values, a key that was absent included, and redoes', async () => {
    const h = await ready();
    await h.run((e) => e.setStyle({ font: 'mono' }));
    await h.run((e) => e.setStyle({ font: 'serif', doc_color: '#101820' }));
    h.take();
    await h.run((e) => e.undo());
    expect(h.take()).toEqual([
      {
        op: 'write',
        entity: 'page_blocks',
        id: P,
        fields: { block_props: { font: 'mono', doc_color: null } },
      },
    ]);
    expect(h.page().style.font).toBe('mono');
    await h.run((e) => e.redo());
    expect(h.page().style).toMatchObject({ font: 'serif', docColor: '#101820' });
    expect(h.editor.canRedo).toBe(false);
  });
});

describe('blocks', () => {
  it('adds a block with every create field, keyed between the blocks shown', async () => {
    const h = await ready();
    const a = await h.run((e) => e.addBlock('text', { style: 'heading' }, {}));
    const b = await h.run((e) => e.addBlock('row', { title: 'Hotels', layout: 'grid' }, {}));
    h.take();
    const ka = h.page().byId.get(a)!.key!;
    const kb = h.page().byId.get(b)!.key!;
    expect(ka).toBe(between(null, null));
    expect(kb).toBe(between(ka, null));
    const c = await h.run((e) => e.addBlock('divider', {}, { index: 1 }));
    expect(h.take()).toEqual([
      {
        op: 'write',
        entity: 'page_blocks',
        id: c,
        fields: {
          collection_id: C,
          parent_id: null,
          kind: 'divider',
          sort_key: between(ka, kb),
          block_props: {},
        },
      },
    ]);
    expect(bodyIds(h)).toEqual([a, c, b]);
  });

  it('keys from the siblings shown, not from every live block', async () => {
    const h = await ready();
    const [a, b, c] = [
      await h.run((e) => e.addBlock('text', {}, {})),
      await h.run((e) => e.addBlock('text', {}, {})),
      await h.run((e) => e.addBlock('text', {}, {})),
    ];
    h.take();
    // The UI shows a and c only (b is filtered out); a new block at index 1 goes between them.
    const ka = h.page().byId.get(a)!.key!;
    const kc = h.page().byId.get(c)!.key!;
    const d = await h.run((e) => e.addBlock('divider', {}, { index: 1 }, [a, c]));
    expect(h.page().byId.get(d)!.key).toBe(between(ka, kc));
    // between('V', 't') is 'h', which sorts before b's 'l': the hidden block keeps its place.
    expect(bodyIds(h)).toEqual([a, d, b, c]);
  });

  it('puts tabs among tabs and blocks inside a tab; refuses a wrong parent', async () => {
    const h = await ready();
    const tab = await h.run((e) => e.addBlock('tab', { name: 'Ideas' }, {}));
    const text = await h.run((e) => e.addBlock('text', {}, { parent: tab }));
    const row = await h.run((e) => e.addBlock('row', {}, {}));
    expect(h.page().tabs.map((t) => t.id)).toEqual([tab]);
    expect(
      h
        .page()
        .byId.get(tab)!
        .children.map((b) => b.id),
    ).toEqual([text]);
    await expect(h.editor.addBlock('text', {}, { parent: row })).rejects.toBeInstanceOf(
      PageEditError,
    );
    await expect(h.editor.addBlock('tab', {}, { parent: tab })).rejects.toBeInstanceOf(
      PageEditError,
    );
    await expect(h.editor.addBlock('page', {}, {})).rejects.toBeInstanceOf(PageEditError);
  });

  it('updates only the changed props, as a map; null removes a key; undo restores', async () => {
    const h = await ready();
    const row = await h.run((e) => e.addBlock('row', { title: 'Hotels', layout: 'grid' }, {}));
    h.take();
    await h.run((e) =>
      e.updateBlock(row, { title: 'Hotels', layout: 'bento', subtitle: 'Kyoto', size: null }),
    );
    expect(h.take()).toEqual([
      {
        op: 'write',
        entity: 'page_blocks',
        id: row,
        fields: { block_props: { layout: 'bento', subtitle: 'Kyoto' } },
      },
    ]);
    await h.run((e) => e.updateBlock(row, { title: null }));
    expect(h.take()[0].fields).toEqual({ block_props: { title: null } });
    expect(h.page().byId.get(row)!.props).toEqual({ layout: 'bento', subtitle: 'Kyoto' });
    await h.run((e) => e.undo());
    await h.run((e) => e.undo());
    expect(h.take().map((w) => w.fields)).toEqual([
      { block_props: { title: 'Hotels' } },
      { block_props: { layout: 'grid', subtitle: null } },
    ]);
    expect(h.page().byId.get(row)!.props).toEqual({ title: 'Hotels', layout: 'grid' });
  });

  it('refuses props over 64 KiB', async () => {
    const h = await ready();
    const text = await h.run((e) => e.addBlock('text', {}, {}));
    await expect(h.editor.updateBlock(text, { doc: 'x'.repeat(70_000) })).rejects.toMatchObject({
      code: 'too_large',
    });
  });

  it('measures props as the server does (their jsonb text), not as JSON.stringify writes them', async () => {
    // The review's case: a doc of many text nodes JSON.stringify writes in about 60 KB is over
    // 64 KiB as jsonb text; the server refused it and typing failed without a word.
    const h = await ready();
    const text = await h.run((e) => e.addBlock('text', {}, {}));
    const content = Array.from({ length: 1_580 }, (_, i) => ({
      type: 'text',
      text: `w${i % 10}`,
      marks: [],
    }));
    const doc = { type: 'paragraph', content };
    expect(new TextEncoder().encode(JSON.stringify({ doc })).length).toBeLessThan(65_536);
    expect(jsonbBytes({ doc })).toBeGreaterThan(65_536);
    await expect(h.editor.updateBlock(text, { doc })).rejects.toMatchObject({ code: 'too_large' });
    await expect(h.editor.addBlock('text', { doc }, {})).rejects.toMatchObject({
      code: 'too_large',
    });
  });

  it('recovers a block whose create the server refused: its next write creates it whole', async () => {
    // Like a board's nodes: a text block's create paused in Needs attention (invalid), and every
    // later edit sent only the props that changed, so the server refused those too (no row).
    const h = await ready();
    const tab = await h.run((e) => e.addBlock('tab', { title: 'Plan' }, {}));
    const text = await h.run((e) => e.addBlock('text', { doc: 'a', style: 'h1' }, { parent: tab }));
    const [create] = await h.account.store.outboxFor('page_blocks', text);
    await h.account.store.pauseOp(create.clientChangeId, 'invalid', { status: 'invalid' });
    h.take();
    await h.run((e) => e.updateBlock(text, { doc: 'ab' }));
    const [write] = h.take();
    const row = await h.row('page_blocks', text);
    expect(write.fields).toEqual({
      collection_id: C,
      parent_id: tab,
      kind: 'text',
      sort_key: row!.sort_key,
      block_props: { doc: 'ab', style: 'h1' },
    });
    // Once a write is on its way (or the server has the row), edits send only what changed.
    await h.run((e) => e.updateBlock(text, { doc: 'abc' }));
    expect(h.take().map((w) => w.fields)).toEqual([{ block_props: { doc: 'abc' } }]);
  });

  it('sends only what changed for a block the server acknowledged but this browser has not pulled', async () => {
    const h = await ready();
    const text = await h.run((e) => e.addBlock('text', { doc: 'a' }, {}));
    for (const op of await h.account.store.outboxFor('page_blocks', text)) {
      await h.account.store.removeOp(op.clientChangeId);
    }
    h.take();
    await h.run((e) => e.updateBlock(text, { doc: 'ab' }));
    expect(h.take().map((w) => w.fields)).toEqual([{ block_props: { doc: 'ab' } }]);
  });

  it('groups typing in one block into one undo step', async () => {
    let now = 1_000;
    const h = await ready();
    const editor = new PageEditor(h.account, C, h.page, { newId, now: () => now });
    const text = await editor.addBlock('text', { doc: 'a' }, {});
    await h.refresh();
    for (const doc of ['ab', 'abc', 'abcd']) {
      now += 300;
      await editor.updateBlock(text, { doc }, { coalesce: true });
      await h.refresh();
    }
    now += 5_000;
    await editor.updateBlock(text, { doc: 'abcde' }, { coalesce: true });
    await h.refresh();
    await editor.undo();
    await h.refresh();
    expect(h.page().byId.get(text)!.props.doc).toBe('abcd');
    await editor.undo();
    await h.refresh();
    expect(h.page().byId.get(text)!.props.doc).toBe('a');
  });

  it('redoes every key a coalesced typing step changed, and undoes every one', async () => {
    let now = 1_000;
    const h = await ready();
    const editor = new PageEditor(h.account, C, h.page, { newId, now: () => now });
    const text = await editor.addBlock('text', { doc: 'a', title: 'T1' }, {});
    await h.refresh();
    const props = () => h.page().byId.get(text)!.props;
    // The first edit changes both keys; the second only `doc`, so its own step names `doc` only.
    now += 300;
    await editor.updateBlock(text, { doc: 'ab', title: 'T2' }, { coalesce: true });
    now += 300;
    await editor.updateBlock(text, { doc: 'abc', title: 'T2' }, { coalesce: true });
    await editor.undo();
    await h.refresh();
    expect(props()).toMatchObject({ doc: 'a', title: 'T1' });
    await editor.redo();
    await h.refresh();
    expect(props()).toMatchObject({ doc: 'abc', title: 'T2' });
    // The other way round: the first edit leaves `title` as it was, a later one changes it.
    now += 5_000;
    await editor.updateBlock(text, { doc: 'abcd', title: 'T2' }, { coalesce: true });
    now += 300;
    await editor.updateBlock(text, { doc: 'abcde', title: 'T3' }, { coalesce: true });
    await editor.undo();
    await h.refresh();
    expect(props()).toMatchObject({ doc: 'abc', title: 'T2' });
    await editor.redo();
    await h.refresh();
    expect(props()).toMatchObject({ doc: 'abcde', title: 'T3' });
  });

  it('moves a block by the siblings shown, into a tab and back', async () => {
    const h = await ready();
    const [a, b, c] = [
      await h.run((e) => e.addBlock('text', {}, {})),
      await h.run((e) => e.addBlock('row', {}, {})),
      await h.run((e) => e.addBlock('divider', {}, {})),
    ];
    const tab = await h.run((e) => e.addBlock('tab', {}, {}));
    h.take();
    await h.run((e) => e.moveBlock(c, { parent: null, index: 0 }, bodyIds(h)));
    expect(h.take()).toEqual([
      {
        op: 'write',
        entity: 'page_blocks',
        id: c,
        fields: { parent_id: null, sort_key: between(null, h.page().byId.get(a)!.key) },
      },
    ]);
    expect(bodyIds(h)).toEqual([c, a, b]);
    await h.run((e) => e.moveBlock(b, { parent: tab, index: 0 }));
    expect(bodyIds(h)).toEqual([c, a]);
    expect(
      h
        .page()
        .byId.get(tab)!
        .children.map((x) => x.id),
    ).toEqual([b]);
    await h.run((e) => e.undo());
    expect(bodyIds(h)).toEqual([c, a, b]);
    await h.run((e) => e.undo());
    expect(bodyIds(h)).toEqual([a, b, c]);
    await expect(h.editor.moveBlock(tab, { parent: tab, index: 0 })).rejects.toBeInstanceOf(
      PageEditError,
    );
  });

  it('re-keys only the tied siblings when the neighbors’ keys tie', async () => {
    const h = await ready();
    const [a, b, c] = [
      await h.run((e) => e.addBlock('text', {}, {})),
      await h.run((e) => e.addBlock('text', {}, {})),
      await h.run((e) => e.addBlock('text', {}, {})),
    ];
    // Two browsers gave a and b the same key.
    await h.account.write('page_blocks', a, { sort_key: 'V' });
    await h.account.write('page_blocks', b, { sort_key: 'V' });
    await h.refresh();
    h.take();
    const cKey = h.page().byId.get(c)!.key;
    await h.run((e) => e.moveBlock(c, { parent: null, index: 1 }, bodyIds(h)));
    // a keeps its key; the moved block and the later block of the tie get keys after it (review,
    // 2026-11-29: not the whole container renumbered).
    const second = between('V', null);
    expect(h.take()).toEqual([
      {
        op: 'write',
        entity: 'page_blocks',
        id: c,
        fields: { parent_id: null, sort_key: between('V', second) },
      },
      { op: 'write', entity: 'page_blocks', id: b, fields: { sort_key: second } },
    ]);
    expect(bodyIds(h)).toEqual([a, c, b]);
    // Undo writes the previous values back, last write first.
    await h.run((e) => e.undo());
    expect(h.take()).toEqual([
      { op: 'write', entity: 'page_blocks', id: b, fields: { sort_key: 'V' } },
      { op: 'write', entity: 'page_blocks', id: c, fields: { parent_id: null, sort_key: cKey } },
    ]);
  });

  it('tombstones a block and what it holds; undo brings them back, with the row’s items', async () => {
    const h = await ready();
    const tab = await h.run((e) => e.addBlock('tab', { name: 'Ideas' }, {}));
    const row = await h.run((e) => e.addBlock('row', { title: 'Hotels' }, { parent: tab }));
    const text = await h.run((e) => e.addBlock('text', { doc: 'x' }, { parent: tab }));
    await h.run((e) => e.moveItems([I[1], I[2]], { block: row, index: 0 }, []));
    h.take();
    await h.run((e) => e.deleteBlock(tab));
    expect(h.take()).toEqual([
      { op: 'delete', entity: 'page_blocks', id: row },
      { op: 'delete', entity: 'page_blocks', id: text },
      { op: 'delete', entity: 'page_blocks', id: tab },
    ]);
    expect(h.page().tabs).toEqual([]);
    expect(rowIds(h, null)).toEqual(I.slice(0, 6));

    await h.run((e) => e.undo());
    const writes = h.take();
    // Rows cannot be restored (02 §7: restore is for items), so they come back under new ids.
    expect(writes.every((w) => w.op === 'write')).toBe(true);
    const [newTab] = h.page().tabs;
    expect(newTab.id).not.toBe(tab);
    expect(newTab.props).toEqual({ name: 'Ideas' });
    const [newRow, newText] = newTab.children;
    expect(newRow.props).toEqual({ title: 'Hotels' });
    expect(newText.props).toEqual({ doc: 'x' });
    expect(h.editor.resolve(row)).toBe(newRow.id);
    expect(rowIds(h, newRow.id)).toEqual([I[1], I[2]]);
    expect(writes.filter((w) => w.entity === 'collection_places')).toEqual([
      {
        op: 'write',
        entity: 'collection_places',
        id: placeId(C, I[1]),
        fields: { block_id: newRow.id, sort_key: h.page().keyOf.get(I[1]) },
      },
      {
        op: 'write',
        entity: 'collection_places',
        id: placeId(C, I[2]),
        fields: { block_id: newRow.id, sort_key: h.page().keyOf.get(I[2]) },
      },
    ]);

    await h.run((e) => e.redo());
    expect(h.take()).toEqual([
      { op: 'delete', entity: 'page_blocks', id: newRow.id },
      { op: 'delete', entity: 'page_blocks', id: newText.id },
      { op: 'delete', entity: 'page_blocks', id: newTab.id },
    ]);
    await h.run((e) => e.undo());
    expect(rowIds(h, h.editor.resolve(row))).toEqual([I[1], I[2]]);
  });

  it('deletes a tab and keeps its blocks: one transaction and one undo step, from stored rows', async () => {
    const h = await ready();
    const body = await h.run((e) => e.addBlock('divider', {}, {}));
    const tab = await h.run((e) => e.addBlock('tab', { name: 'Ideas' }, {}));
    const text = await h.run((e) => e.addBlock('text', { doc: 'x' }, { parent: tab }));
    const board = await h.run((e) => e.addBlock('board', {}, { parent: tab }));
    await h.editor.writeBoard(board, [{ id: 'e1', type: 'rectangle', version: 1, index: 'a1' }]);
    // A block the page does not show yet (it is not rebuilt): the stored rows decide.
    const late = await h.editor.addBlock('text', { doc: 'late' }, { parent: tab }, [text, board]);
    expect(h.page().byId.has(late)).toBe(false);
    h.take();
    await h.run((e) => e.deleteBlock(tab, { keepChildren: true }));
    const writes = h.take();
    expect(writes.filter((w) => w.op === 'delete')).toEqual([
      { op: 'delete', entity: 'page_blocks', id: tab },
    ]);
    expect(h.page().tabs).toEqual([]);
    expect(bodyIds(h)).toEqual([body, text, board, late]);
    expect(h.page().boards.get(board)).toHaveLength(1);
    for (const id of [text, board, late]) {
      expect((await h.row('page_blocks', id))?.parent_id).toBeNull();
    }
    // One undo puts the tab back with its blocks inside, in their order.
    await h.run((e) => e.undo());
    expect(bodyIds(h)).toEqual([body]);
    const [back] = h.page().tabs;
    expect(back.props).toEqual({ name: 'Ideas' });
    expect(back.children.map((b) => b.id)).toEqual([text, board, late]);
    expect(h.page().boards.get(board)).toHaveLength(1);
    await h.run((e) => e.redo());
    expect(h.page().tabs).toEqual([]);
    expect(bodyIds(h)).toEqual([body, text, board, late]);
  });

  it('deletes what a tab holds as stored, even a block the page does not show yet', async () => {
    const h = await ready();
    const tab = await h.run((e) => e.addBlock('tab', { name: 'Ideas' }, {}));
    const text = await h.run((e) => e.addBlock('text', { doc: 'x' }, { parent: tab }));
    const late = await h.editor.addBlock('text', { doc: 'late' }, { parent: tab }, [text]);
    h.take();
    await h.run((e) => e.deleteBlock(tab));
    expect(h.take()).toEqual([
      { op: 'delete', entity: 'page_blocks', id: text },
      { op: 'delete', entity: 'page_blocks', id: late },
      { op: 'delete', entity: 'page_blocks', id: tab },
    ]);
    expect(bodyIds(h)).toEqual([]);
  });

  it('keeps children only for a tab', async () => {
    const h = await ready();
    const board = await h.run((e) => e.addBlock('board', {}, {}));
    await expect(h.editor.deleteBlock(board, { keepChildren: true })).rejects.toMatchObject({
      code: 'wrong_kind',
    });
  });

  it('saves a board’s view off the undo stack, and only a whole view on a board', async () => {
    const h = await ready();
    const board = await h.run((e) => e.addBlock('board', { note: 'k' }, {}));
    const text = await h.run((e) => e.addBlock('text', { doc: 'x' }, {}));
    h.take();
    const view = { x: 10, y: -4, zoom: 1.5 };
    await h.run((e) => e.setBoardView(board, view));
    expect(h.take()).toEqual([
      { op: 'write', entity: 'page_blocks', id: board, fields: { block_props: { view } } },
    ]);
    expect(h.page().byId.get(board)?.props).toEqual({ note: 'k', view });
    // The same view again writes nothing; an incomplete one is not written.
    await h.run((e) => e.setBoardView(board, { ...view }));
    await h.run((e) => e.setBoardView(board, { x: 1, y: Number.NaN, zoom: 1 }));
    await h.run((e) => e.setBoardView(board, { x: 1, y: 2, zoom: 0 }));
    expect(h.take()).toEqual([]);
    // Not an undo step: undo takes back the text block, and the view stays.
    await h.run((e) => e.undo());
    expect(h.page().byId.has(text)).toBe(false);
    expect(h.page().byId.get(board)?.props).toEqual({ note: 'k', view });
    // null clears it; only a board takes a view.
    await h.run((e) => e.setBoardView(board, null));
    expect(h.page().byId.get(board)?.props).toEqual({ note: 'k' });
    const other = await h.run((e) => e.addBlock('divider', {}, {}));
    await expect(h.editor.setBoardView(other, view)).rejects.toMatchObject({ code: 'wrong_kind' });
    await expect(h.editor.setBoardView(text, view)).rejects.toMatchObject({ code: 'not_found' });
  });

  it('never deletes the page block', async () => {
    const h = await ready();
    await expect(h.editor.deleteBlock(P)).rejects.toBeInstanceOf(PageEditError);
  });

  it('writes page props only through setStyle, and a node only through its board', async () => {
    const h = await ready();
    await expect(h.editor.updateBlock(P, { accent: 'not a color' })).rejects.toMatchObject({
      code: 'wrong_kind',
    });
    const board = await h.run((e) => e.addBlock('board', {}, {}));
    await h.editor.writeBoard(board, [{ id: 'e1', type: 'rectangle', version: 1, index: 'a1' }]);
    await expect(
      h.editor.updateBlock(nodeId(board, 'e1'), { el: { id: 'e1', type: 'x', version: 0 } }),
    ).rejects.toMatchObject({ code: 'wrong_kind' });
  });

  it('undoes a node delete under a fresh generation, again and again, never onto a tombstone', async () => {
    const h = await ready();
    const board = await h.run((e) => e.addBlock('board', {}, {}));
    const el: BoardElement = { id: 'e1', type: 'rectangle', version: 3, index: 'a1' };
    await h.editor.writeBoard(board, [el]);
    await h.refresh();
    const first = nodeId(board, 'e1');
    await h.run((e) => e.deleteBlock(first));
    expect(h.page().boards.get(board)).toEqual([]);
    await h.run((e) => e.undo());
    const back = h.editor.resolve(first);
    expect(back).toBe(nodeId(board, 'e1', 1));
    expect((await h.row('page_blocks', back))?.deleted_at).toBeNull();
    expect(nodesToElements(h.page().boards.get(board)!)).toEqual([el]);
    await h.run((e) => e.redo());
    expect((await h.row('page_blocks', back))?.deleted_at).not.toBeNull();
    await h.run((e) => e.undo());
    expect(h.editor.resolve(first)).toBe(nodeId(board, 'e1', 2));
    expect(nodesToElements(h.page().boards.get(board)!)).toEqual([el]);
  });

  it('writes an element Excalidraw’s undo brings back under a fresh node, never its tombstone', async () => {
    const h = await ready();
    const board = await h.run((e) => e.addBlock('board', {}, {}));
    const el: BoardElement = { id: 'e1', type: 'rectangle', version: 3, index: 'a1' };
    await h.editor.writeBoard(board, [el]);
    await h.editor.writeBoard(board, [{ ...el, version: 4, isDeleted: true }]);
    expect((await h.row('page_blocks', nodeId(board, 'e1')))?.deleted_at).not.toBeNull();
    const back = { ...el, version: 5, isDeleted: false };
    const out = await h.editor.writeBoard(board, [back]);
    expect(out.writes).toEqual([
      expect.objectContaining({ op: 'write', id: nodeId(board, 'e1', 1) }),
    ]);
    await h.refresh();
    expect(nodesToElements(h.page().boards.get(board)!)).toEqual([back]);
  });

  it('follows aliases without looping, whatever they hold', async () => {
    const h = await ready();
    const alias = (h.editor as unknown as { alias: Map<string, string> }).alias;
    alias.set('a', 'b').set('b', 'a').set('c', 'c');
    expect(['a', 'b']).toContain(h.editor.resolve('a'));
    expect(h.editor.resolve('c')).toBe('c');
  });

  it('duplicates a block after itself, with what it holds; undo removes the copy', async () => {
    const h = await ready();
    const tab = await h.run((e) => e.addBlock('tab', { name: 'A' }, {}));
    const after = await h.run((e) => e.addBlock('tab', { name: 'B' }, {}));
    await h.run((e) => e.addBlock('text', { style: 'heading', doc: 'x' }, { parent: tab }));
    h.take();
    const copy = await h.run((e) => e.duplicateBlock(tab));
    expect(h.page().tabs.map((t) => t.id)).toEqual([tab, copy, after]);
    const children = h.page().byId.get(copy)!.children;
    expect(children.map((c) => c.props)).toEqual([{ style: 'heading', doc: 'x' }]);
    const writes = h.take();
    expect(writes).toHaveLength(2);
    expect(writes[1].fields).toMatchObject({ parent_id: copy, kind: 'text', collection_id: C });
    await h.run((e) => e.undo());
    expect(h.page().tabs.map((t) => t.id)).toEqual([tab, after]);
  });
});

describe('moving items', () => {
  it('first move into a row writes the place with every create field', async () => {
    const h = await ready();
    const row = await h.run((e) => e.addBlock('row', {}, {}));
    h.take();
    await h.run((e) => e.moveItems([I[3]], { block: row, index: 0 }, rowIds(h, row)));
    expect(h.take()).toEqual([
      {
        op: 'write',
        entity: 'collection_places',
        id: placeId(C, I[3]),
        fields: {
          collection_id: C,
          item_id: I[3],
          block_id: row,
          sort_key: between(null, null),
        },
      },
    ]);
    expect(rowIds(h, row)).toEqual([I[3]]);
    expect(rowIds(h, null)).toEqual([I[0], I[1], I[2], I[4], I[5]]);
    // Undo puts it back where it was: no place at all.
    await h.run((e) => e.undo());
    expect(h.take()).toEqual([
      {
        op: 'write',
        entity: 'collection_places',
        id: placeId(C, I[3]),
        fields: { block_id: null, sort_key: null },
      },
    ]);
    expect(rowIds(h, null)).toEqual(I.slice(0, 6));
    await h.run((e) => e.redo());
    expect(rowIds(h, row)).toEqual([I[3]]);
  });

  it('keys from the order shown, and leaves other places alone', async () => {
    const h = await ready();
    const row = await h.run((e) => e.addBlock('row', {}, {}));
    await h.run((e) => e.moveItems([I[0], I[1], I[2]], { block: row, index: 0 }, []));
    h.take();
    expect(rowIds(h, row)).toEqual([I[0], I[1], I[2]]);
    const key = (x: string) => h.page().keyOf.get(x)!;
    // I[1] is hidden by a filter: the user sees I[0], I[2] and drops I[3] between them.
    await h.run((e) => e.moveItems([I[3]], { block: row, index: 1 }, [I[0], I[2]]));
    const [w] = h.take();
    expect(w.fields).toEqual({
      collection_id: C,
      item_id: I[3],
      block_id: row,
      sort_key: between(key(I[0]), key(I[2])),
    });
    // Reordering inside the row.
    await h.run((e) => e.moveItems([I[0]], { block: row, index: 4 }, rowIds(h, row)));
    expect(h.take()).toEqual([
      {
        op: 'write',
        entity: 'collection_places',
        id: placeId(C, I[0]),
        fields: { block_id: row, sort_key: between(key(I[2]), null) },
      },
    ]);
    expect(rowIds(h, row)).toEqual([I[1], I[3], I[2], I[0]]);
  });

  it('moves a selection together, in the order given', async () => {
    const h = await ready();
    const row = await h.run((e) => e.addBlock('row', {}, {}));
    await h.run((e) => e.moveItems([I[5], I[4]], { block: row, index: 0 }, []));
    expect(rowIds(h, row)).toEqual([I[5], I[4]]);
    await h.run((e) => e.moveItems([I[0], I[1]], { block: row, index: 1 }, rowIds(h, row)));
    expect(rowIds(h, row)).toEqual([I[5], I[0], I[1], I[4]]);
    // One undo step for the whole selection.
    await h.run((e) => e.undo());
    expect(rowIds(h, row)).toEqual([I[5], I[4]]);
  });

  it('keys the unkeyed items it passes, and only those, in "Everything else"', async () => {
    const h = await ready();
    // All six are unkeyed, newest first. Drag I[0] after I[2].
    await h.run((e) => e.moveItems([I[0]], { block: null, index: 2 }, rowIds(h, null)));
    const writes = h.take();
    // I[1], I[2] stay unkeyed first; I[0] needs a key, and so do the three after it.
    expect(writes.map((w) => w.id)).toEqual([I[0], I[3], I[4], I[5]].map((x) => placeId(C, x)));
    expect(rowIds(h, null)).toEqual([I[1], I[2], I[0], I[3], I[4], I[5]]);
    // Dropping right after the unkeyed head writes only the moved item.
    await h.run((e) => e.moveItems([I[5]], { block: null, index: 2 }, rowIds(h, null)));
    const [w] = h.take();
    expect(w.id).toBe(placeId(C, I[5]));
    expect(w.fields).toEqual({
      block_id: null,
      sort_key: between(null, h.page().keyOf.get(I[0])!),
    });
    expect(rowIds(h, null)).toEqual([I[1], I[2], I[5], I[0], I[3], I[4]]);
  });

  it('re-keys only the tied items when the neighbors’ keys tie', async () => {
    const h = await ready();
    const row = await h.run((e) => e.addBlock('row', {}, {}));
    await h.run((e) => e.moveItems([I[0], I[1], I[2]], { block: row, index: 0 }, []));
    for (const x of [I[0], I[1]])
      await h.account.write('collection_places', placeId(C, x), { sort_key: 'V' });
    await h.refresh();
    h.take();
    expect(rowIds(h, row)).toEqual([I[0], I[1], I[2]]);
    await h.run((e) => e.moveItems([I[2]], { block: row, index: 1 }, rowIds(h, row)));
    const second = between('V', null);
    expect(h.take()).toEqual([
      {
        op: 'write',
        entity: 'collection_places',
        id: placeId(C, I[2]),
        fields: { block_id: row, sort_key: between('V', second) },
      },
      {
        op: 'write',
        entity: 'collection_places',
        id: placeId(C, I[1]),
        fields: { block_id: row, sort_key: second },
      },
    ]);
    expect(rowIds(h, row)).toEqual([I[0], I[2], I[1]]);
  });

  it('renumbers the container when a key would pass 64 characters', async () => {
    const h = await ready();
    const row = await h.run((e) => e.addBlock('row', {}, {}));
    await h.run((e) => e.moveItems([I[0], I[1], I[2]], { block: row, index: 0 }, []));
    await h.account.write('collection_places', placeId(C, I[0]), { sort_key: 'V'.repeat(64) });
    await h.account.write('collection_places', placeId(C, I[1]), {
      sort_key: `${'V'.repeat(63)}W`,
    });
    await h.refresh();
    h.take();
    await h.run((e) => e.moveItems([I[2]], { block: row, index: 1 }, rowIds(h, row)));
    const writes = h.take();
    expect(writes.map((w) => w.fields?.sort_key)).toEqual(spread(3));
    expect(writes.every((w) => String(w.fields?.sort_key).length <= 64)).toBe(true);
    expect(rowIds(h, row)).toEqual([I[0], I[2], I[1]]);
    // Undo restores every key it touched.
    await h.run((e) => e.undo());
    expect(h.page().keyOf.get(I[0])).toBe('V'.repeat(64));
    expect(rowIds(h, row)).toEqual([I[0], I[1], I[2]]);
  });

  it('moves out of a row to "Everything else" and into a smart row', async () => {
    const h = await ready();
    const row = await h.run((e) => e.addBlock('row', {}, {}));
    await h.run((e) => e.moveItems([I[0], I[1]], { block: row, index: 0 }, []));
    await h.run((e) => e.moveItems([I[1]], { block: null, index: 0 }, rowIds(h, null)));
    expect(rowIds(h, row)).toEqual([I[0]]);
    expect(rowIds(h, null)[0]).toBe(I[1]);
    expect(h.page().rowOf.get(I[1])).toBeNull();
  });

  it('ignores items that are not in the collection and refuses a target that is not a row', async () => {
    const h = await ready();
    const text = await h.run((e) => e.addBlock('text', {}, {}));
    h.take();
    await h.run((e) => e.moveItems([I[7]], { block: null, index: 0 }, rowIds(h, null)));
    expect(h.take()).toEqual([]);
    await expect(h.editor.moveItems([I[0]], { block: text, index: 0 }, [])).rejects.toBeInstanceOf(
      PageEditError,
    );
  });

  it('makes a new row holding the items, as one undo step', async () => {
    const h = await ready();
    const first = await h.run((e) => e.addBlock('text', {}, {}));
    h.take();
    const row = await h.run((e) => e.createRowWith([I[2], I[0]], { index: 0 }, { title: 'New' }));
    const writes = h.take();
    expect(writes[0]).toMatchObject({
      op: 'write',
      entity: 'page_blocks',
      id: row,
      fields: { kind: 'row', parent_id: null, block_props: { title: 'New' } },
    });
    expect(writes.slice(1).map((w) => w.id)).toEqual([placeId(C, I[2]), placeId(C, I[0])]);
    expect(bodyIds(h)).toEqual([row, first]);
    expect(rowIds(h, row)).toEqual([I[2], I[0]]);
    await h.run((e) => e.undo());
    expect(bodyIds(h)).toEqual([first]);
    expect(rowIds(h, null)).toEqual(I.slice(0, 6));
  });
});

describe('text', () => {
  const para = (text: string, marks?: unknown[]) => ({
    type: 'paragraph',
    content: text ? [{ type: 'text', text, ...(marks ? { marks } : {}) }] : [],
  });

  it('joins two docs, merging touching text with the same marks', () => {
    const bold = [{ type: 'bold' }];
    expect(joinDocs(para('Hello '), para('world'))).toEqual(para('Hello world'));
    expect(joinDocs(para('a', bold), para('b'))).toEqual({
      type: 'paragraph',
      content: [
        { type: 'text', text: 'a', marks: bold },
        { type: 'text', text: 'b' },
      ],
    });
    expect(joinDocs(para(''), para('b'))).toEqual(para('b'));
    expect(joinDocs(null, para('b'))).toEqual(para('b'));
    expect(docLength(para('Hello'))).toBe(5);
    expect(
      docLength({
        type: 'paragraph',
        content: [{ type: 'hardBreak' }, { type: 'text', text: 'ab' }],
      }),
    ).toBe(3);
    expect(docLength(null)).toBe(0);
  });

  it('splits a block: Enter continues a list, else starts body text', async () => {
    const h = await ready();
    const a = await h.run((e) =>
      e.addBlock('text', { style: 'todo', checked: true, doc: para('ab') }, {}),
    );
    const z = await h.run((e) => e.addBlock('divider', {}, {}));
    h.take();
    const b = await h.run((e) => e.splitText(a, para('a'), para('b')));
    expect(bodyIds(h)).toEqual([a, b, z]);
    expect(h.page().byId.get(a)!.props).toMatchObject({ doc: para('a'), checked: true });
    expect(h.page().byId.get(b)!.props).toEqual({ style: 'todo', checked: false, doc: para('b') });
    const c = await h.run((e) => e.addBlock('text', { style: 'heading', doc: para('T') }, {}));
    const d = await h.run((e) => e.splitText(c, para('T'), para('')));
    expect(h.page().byId.get(d)!.props).toEqual({ doc: para('') });
    // One undo step undoes the whole split.
    await h.run((e) => e.undo());
    expect(h.page().byId.has(d)).toBe(false);
  });

  it('Backspace at the start: a styled block turns into body text, body text merges up', async () => {
    const h = await ready();
    const a = await h.run((e) => e.addBlock('text', { doc: para('Hello ') }, {}));
    const b = await h.run((e) => e.addBlock('text', { style: 'bullet', doc: para('world') }, {}));
    expect(await h.run((e) => e.mergeText(b))).toEqual({ into: b, offset: 0 });
    expect(h.page().byId.get(b)!.props.style).toBeUndefined();
    expect(await h.run((e) => e.mergeText(b))).toEqual({ into: a, offset: 6 });
    expect(bodyIds(h)).toEqual([a]);
    expect(h.page().byId.get(a)!.props.doc).toEqual(para('Hello world'));
    expect(await h.run((e) => e.mergeText(a))).toBeNull();
    await h.run((e) => e.undo());
    expect(bodyIds(h)).toHaveLength(2);
    expect(h.page().byId.get(a)!.props.doc).toEqual(para('Hello '));
  });
});

describe('the undo stack', () => {
  it('groups a transaction into one step, and a new edit clears redo', async () => {
    const h = await ready();
    const changes: number[] = [];
    h.editor.history.subscribe(() => changes.push(1));
    await h.run((e) =>
      e.transaction(async (tx) => {
        await tx.addBlock('text', {}, {});
        await tx.addBlock('divider', {}, {});
      }),
    );
    expect(bodyIds(h)).toHaveLength(2);
    await h.run((e) => e.undo());
    expect(bodyIds(h)).toHaveLength(0);
    expect(h.editor.canRedo).toBe(true);
    await h.run((e) => e.addBlock('row', {}, {}));
    expect(h.editor.canRedo).toBe(false);
    expect(changes.length).toBeGreaterThanOrEqual(3);
    expect(await h.editor.redo()).toBe(false);
  });

  it('keeps nothing from a failed transaction', async () => {
    const h = await ready();
    await expect(
      h.editor.transaction(async (tx) => {
        await tx.addBlock('text', {}, {});
        throw new Error('boom');
      }),
    ).rejects.toThrow('boom');
    await h.refresh();
    expect(bodyIds(h)).toEqual([]);
    expect(h.editor.canUndo).toBe(false);
  });

  it('queues an edit that starts while another is saving; each undoes on its own', async () => {
    const h = await ready();
    const text = await h.run((e) => e.addBlock('text', { doc: 'A' }, {}));
    // The UI types into the text block while a new divider is being saved (an event handler:
    // outside the divider's transaction).
    let typing: Promise<void> | null = null;
    const write = h.account.write;
    h.account.write = (entity, id, fields) => {
      typing ??= Dexie.ignoreTransaction(() => h.editor.updateBlock(text, { doc: 'AB' }));
      return write(entity, id, fields);
    };
    const divider = await h.editor.addBlock('divider', {}, {});
    await typing;
    h.account.write = write;
    await h.refresh();
    expect(h.page().byId.get(text)!.props.doc).toBe('AB');
    await h.run((e) => e.undo());
    expect(h.page().byId.get(text)!.props.doc).toBe('A');
    expect(h.page().byId.has(divider)).toBe(true);
    await h.run((e) => e.undo());
    expect(h.page().byId.has(divider)).toBe(false);
    expect(h.page().byId.has(text)).toBe(true);
  });

  it('runs edits started together one after another, one undo step each', async () => {
    const h = await ready();
    const [a, b] = await Promise.all([
      h.editor.addBlock('text', {}, {}),
      h.editor.addBlock('divider', {}, {}),
    ]);
    await h.refresh();
    expect(bodyIds(h)).toEqual([a, b]);
    await h.run((e) => e.undo());
    expect(bodyIds(h)).toEqual([a]);
  });

  it('refuses an editor call inside its own transaction instead of waiting forever', async () => {
    const h = await ready();
    await expect(
      h.editor.transaction(async () => {
        await h.editor.addBlock('text', {}, {});
      }),
    ).rejects.toThrow(/tx/);
    await h.refresh();
    expect(bodyIds(h)).toEqual([]);
    // A transaction's tx ends with it.
    let kept: Parameters<Parameters<PageEditor['transaction']>[0]>[0] | null = null;
    await h.editor.transaction(async (tx) => {
      kept = tx;
    });
    await expect(kept!.addBlock('text', {}, {})).rejects.toThrow(/ended/);
  });

  it('assignKeys keeps keyed anchors and the unkeyed head', () => {
    const slot = (id: string, key: string | null, moving = false) => ({ id, key, moving });
    expect(assignKeys([slot('a', null), slot('m', null, true), slot('b', 'V')])).toEqual(
      new Map([['m', between(null, 'V')]]),
    );
    expect(assignKeys([slot('a', 'V'), slot('b', 'V'), slot('m', null, true)])).toBeNull();
    const many = assignKeys(Array.from({ length: 40 }, (_, n) => slot(`m${n}`, null, true)))!;
    const keys = [...many.values()];
    expect(keys).toEqual([...keys].sort(compareKeys));
    expect(new Set(keys).size).toBe(40);
    expect(Math.max(...keys.map((k) => k.length))).toBeLessThanOrEqual(3);
  });
});
