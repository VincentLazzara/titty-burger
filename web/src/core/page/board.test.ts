// vitest:board (WP-10.16, ADR-0013 §3): a whiteboard's Excalidraw scene and its `node` blocks.
// Scene to node writes (only elements whose version changed), node rows to the scene in z-order,
// a remote element merged without losing a local one, and item images resolved from the display
// cache. Excalidraw itself is not loaded: elements are plain JSON with its sync fields.
import { describe, expect, it } from 'vitest';
import { uuidV5 } from '@saver/extension/sync/tags';
import { offlineAccount, seed } from '../../test/account';
import {
  MAX_ELEMENT_BYTES,
  elementItem,
  itemFileId,
  itemFiles,
  mergeRemote,
  nodeId,
  nodesToElements,
  sceneToWrites,
  storableElement,
  type BoardElement,
  type BoardNode,
} from './board';
import { PageEditor } from './editor';
import { jsonbBytes } from './jsonb';
import { buildPage, type Page } from './model';

const C = '01920000-0000-7000-8000-0000000000c1';
const B = '01920000-0000-7000-8000-0000000000b1';
const ITEM = '01920000-0000-7000-8000-0000000000a1';
const ctx = { collectionId: C, boardId: B };
/** The create fields every node write carries. */
const created = { collection_id: C, parent_id: B, kind: 'node' };

const el = (id: string, version: number, extra: Partial<BoardElement> = {}): BoardElement => ({
  id,
  type: 'rectangle',
  version,
  versionNonce: 100 + version,
  index: `a${id}`,
  x: 0,
  y: 0,
  width: 10,
  height: 10,
  isDeleted: false,
  ...extra,
});

const node = (e: BoardElement, key: string | null = e.index ?? null): BoardNode => ({
  id: nodeId(B, e.id),
  key,
  props: { el: e },
});

describe('node ids', () => {
  it('are uuidv5 of the element id under the board, so a repeated create writes one row', () => {
    expect(nodeId(B, 'abc')).toBe(uuidV5(B, 'abc'));
    expect(nodeId(B.toUpperCase(), 'abc')).toBe(nodeId(B, 'abc'));
    expect(nodeId(B, 'abc')).not.toBe(nodeId('01920000-0000-7000-8000-0000000000b2', 'abc'));
  });

  it('take a generation after a delete, so an element brought back never lands on a tombstone', () => {
    expect(nodeId(B, 'abc', 0)).toBe(nodeId(B, 'abc'));
    expect(nodeId(B, 'abc', 1)).toBe(uuidV5(B, 'abc:1'));
    expect(nodeId(B, 'abc', 2)).not.toBe(nodeId(B, 'abc', 1));
  });
});

describe('sceneToWrites', () => {
  it('creates a node per new element with every create field, keyed by its z-index', () => {
    const e = el('1', 1);
    expect(sceneToWrites([], [e], ctx)).toEqual({
      writes: [
        {
          op: 'write',
          id: nodeId(B, '1'),
          fields: {
            collection_id: C,
            parent_id: B,
            kind: 'node',
            sort_key: 'a1',
            block_props: { el: e },
          },
        },
      ],
      skipped: [],
    });
  });

  it('writes only elements whose version changed', () => {
    const a = el('1', 3);
    const b = el('2', 5);
    const writes = sceneToWrites([node(a), node(b)], [a, { ...b, version: 6, x: 40 }], ctx).writes;
    expect(writes).toEqual([
      {
        op: 'write',
        id: nodeId(B, '2'),
        fields: { ...created, sort_key: 'a2', block_props: { el: { ...b, version: 6, x: 40 } } },
      },
    ]);
    // Same version, other nonce: a concurrent edit; it is written too.
    expect(sceneToWrites([node(a)], [{ ...a, versionNonce: 7 }], ctx).writes).toHaveLength(1);
    expect(sceneToWrites([node(a), node(b)], [a, b], ctx).writes).toEqual([]);
  });

  it('sends the create fields with every write, so a node whose create was refused is created', () => {
    // A create the server refused (invalid) stays paused; a later write of the same node that
    // carried only block_props would be refused too (kind and collection_id are not null).
    const a = el('1', 3);
    const [w] = sceneToWrites([node(a)], [{ ...a, version: 4 }], ctx).writes;
    expect(w).toMatchObject({
      op: 'write',
      fields: { collection_id: C, kind: 'node', parent_id: B },
    });
  });

  it('moves the sort key with the z-index', () => {
    const a = el('1', 3);
    const writes = sceneToWrites([node(a)], [{ ...a, version: 4, index: 'Zz' }], ctx).writes;
    expect(writes[0]).toMatchObject({ fields: { sort_key: 'Zz' } });
  });

  it('tombstones the node of a deleted element, and ignores a deleted one it never stored', () => {
    const a = el('1', 3);
    expect(
      sceneToWrites(
        [node(a)],
        [{ ...a, version: 4, isDeleted: true }, el('9', 2, { isDeleted: true })],
        ctx,
      ).writes,
    ).toEqual([{ op: 'delete', id: nodeId(B, '1') }]);
  });

  it('brings an element back after a delete under a fresh node, never onto its tombstone', () => {
    const a = el('1', 5);
    // Excalidraw's undo of a delete: the element is live again with a higher version.
    const back = sceneToWrites([], [a], { ...ctx, tombstones: new Set([nodeId(B, '1')]) });
    expect(back.writes).toEqual([
      {
        op: 'write',
        id: nodeId(B, '1', 1),
        fields: {
          collection_id: C,
          parent_id: B,
          kind: 'node',
          sort_key: 'a1',
          block_props: { el: a },
        },
      },
    ]);
    // Deleted twice: the next generation.
    const tombstones = new Set([nodeId(B, '1'), nodeId(B, '1', 1)]);
    expect(sceneToWrites([], [a], { ...ctx, tombstones }).writes[0]).toMatchObject({
      id: nodeId(B, '1', 2),
    });
  });

  it('tombstones every node an element has (two browsers brought it back at once)', () => {
    const a = el('1', 5);
    const twin: BoardNode = { id: nodeId(B, '1', 1), key: 'a1', props: { el: el('1', 4) } };
    expect(
      sceneToWrites([node(a), twin], [{ ...a, version: 6, isDeleted: true }], ctx).writes,
    ).toEqual([
      { op: 'delete', id: nodeId(B, '1') },
      { op: 'delete', id: nodeId(B, '1', 1) },
    ]);
    // A change writes the newest copy.
    expect(sceneToWrites([twin, node(a)], [{ ...a, version: 6 }], ctx).writes).toEqual([
      {
        op: 'write',
        id: nodeId(B, '1'),
        fields: { ...created, sort_key: 'a1', block_props: { el: { ...a, version: 6 } } },
      },
    ]);
  });

  it('keeps the node it has, whatever its id, and the last copy of a repeated element', () => {
    const a = el('1', 3);
    const stored: BoardNode = { id: 'kept-node', key: 'a1', props: { el: a } };
    const writes = sceneToWrites(
      [stored],
      [
        { ...a, version: 4 },
        { ...a, version: 5 },
      ],
      ctx,
    ).writes;
    expect(writes).toEqual([
      {
        op: 'write',
        id: 'kept-node',
        fields: { ...created, sort_key: 'a1', block_props: { el: { ...a, version: 5 } } },
      },
    ]);
  });

  it('thins a long stroke to fit the props limit, and skips what cannot fit', () => {
    const points = Array.from({ length: 6_000 }, (_, i) => [i * 1.23456, Math.sin(i) * 100.98765]);
    const stroke = el('s', 1, { type: 'freedraw', points, pressures: points.map(() => 0.5) });
    const [w] = sceneToWrites([], [stroke], ctx).writes;
    if (w?.op !== 'write') throw new Error('expected a write');
    const stored = (w.fields.block_props as { el: BoardElement }).el;
    expect(jsonbBytes(stored)).toBeLessThanOrEqual(MAX_ELEMENT_BYTES);
    const kept = stored.points as number[][];
    expect(kept.at(-1)).toEqual([round(points.at(-1)![0]), round(points.at(-1)![1])]);
    expect((stored.pressures as number[]).length).toBe(kept.length);
    expect(kept.length).toBeGreaterThan(500);
    const huge = el('t', 1, { type: 'text', text: 'x'.repeat(MAX_ELEMENT_BYTES) });
    expect(sceneToWrites([], [huge], ctx)).toEqual({ writes: [], skipped: ['t'] });
    expect(storableElement(el('1', 1))).toEqual(el('1', 1));
  });
});

const round = (n: number) => Math.round(n * 10) / 10;

describe('storableElement', () => {
  it('measures an element as the server does (its jsonb text), not as JSON.stringify writes it', () => {
    // The review's case: a stroke that JSON.stringify writes under the limit is over 64 KiB as
    // jsonb text, so the server refused it and the node never synced.
    const points = Array.from({ length: 4_400 }, (_, i) => [
      round(i * 0.7),
      round(Math.sin(i / 9) * 40),
    ]);
    const stroke = el('s', 1, { type: 'freedraw', points, pressures: [] });
    expect(new TextEncoder().encode(JSON.stringify(stroke)).length).toBeLessThan(MAX_ELEMENT_BYTES);
    expect(jsonbBytes({ el: stroke })).toBeGreaterThan(65_536);
    const stored = storableElement(stroke)!;
    expect(stored).not.toBe(stroke);
    expect(jsonbBytes(stored)).toBeLessThanOrEqual(MAX_ELEMENT_BYTES);
    expect(jsonbBytes({ el: stored })).toBeLessThanOrEqual(65_536);
  });
});

describe('nodesToElements', () => {
  it('orders by sort key then element id, without deleted, broken or repeated elements', () => {
    const a = el('1', 1, { index: 'a2' });
    const b = el('2', 1, { index: 'a1' });
    const c = el('3', 1, { isDeleted: true });
    const older = el('2', 0, { x: 99 });
    const nodes: BoardNode[] = [
      node(a),
      node(b),
      node(c),
      { id: 'x', key: 'a0', props: { el: older } },
      { id: 'y', key: 'a0', props: { el: { id: 'broken' } } },
      { id: 'z', key: 'a0', props: {} },
      { id: 'w', key: null, row: { id: 'w', sort_key: 'a3', block_props: { el: el('4', 1) } } },
    ];
    expect(nodesToElements(nodes).map((e) => e.id)).toEqual(['2', '1', '4']);
    expect(nodesToElements(nodes).find((e) => e.id === '2')?.x).toBe(0);
  });

  it('maps a later generation back to its element, and skips tombstoned rows', () => {
    const old = el('1', 3, { x: 1 });
    const back = el('1', 5, { x: 2 });
    const row = (id: string, e: BoardElement, deleted: string | null): BoardNode => ({
      id,
      row: { id, sort_key: e.index, block_props: { el: e }, deleted_at: deleted },
    });
    const nodes = [
      row(nodeId(B, '1'), old, '2026-11-07T00:00:00Z'),
      row(nodeId(B, '1', 1), back, null),
    ];
    expect(nodesToElements(nodes)).toEqual([back]);
    // A tombstone with a higher version still does not show.
    const gone = [row(nodeId(B, '1'), el('1', 9), '2026-11-07T00:00:00Z')];
    expect(nodesToElements(gone)).toEqual([]);
  });

  it('reads the page model’s nodes of a board', () => {
    const a = el('1', 1, { index: 'a1' });
    const p: Page = buildPage({
      collectionId: C,
      blocks: [
        {
          id: B,
          collection_id: C,
          kind: 'board',
          parent_id: null,
          sort_key: 'V',
          block_props: {},
          deleted_at: null,
        },
        {
          id: nodeId(B, '1'),
          collection_id: C,
          kind: 'node',
          parent_id: B,
          sort_key: 'a1',
          block_props: { el: a },
          deleted_at: null,
        },
      ],
      places: [],
      members: [],
    });
    expect(nodesToElements(p.boards.get(B)!)).toEqual([a]);
  });
});

describe('mergeRemote', () => {
  it('merges a remote element without losing a local one', () => {
    const shared = el('1', 2);
    const mine = el('2', 1, { index: 'a5' });
    const theirs = el('3', 1, { index: 'a3' });
    const out = mergeRemote([shared, mine], [node(shared), node(theirs)], [node(shared)]);
    expect(out.changed).toBe(true);
    expect(out.elements.map((e) => e.id)).toEqual(['1', '3', '2']);
  });

  it('follows the stored node (the server’s last-writer-wins result), not the higher version', () => {
    // The review's case: this browser wrote v8, another wrote v6 later (a newer HLC), so the
    // server and the other browser hold v6. This browser's v8 is the one its nodes held (it is
    // written), so the nodes win and both browsers show v6.
    const mine = el('1', 8, { x: 8 });
    const theirs = el('1', 6, { x: 6 });
    expect(mergeRemote([mine], [node(theirs)], [node(mine)])).toEqual({
      elements: [theirs],
      changed: true,
    });
    // Equal versions: the stored nonce wins, whichever is lower.
    const a = el('1', 5, { versionNonce: 1, x: 1 });
    const b = el('1', 5, { versionNonce: 9, x: 9 });
    expect(mergeRemote([a], [node(b)], [node(a)]).elements).toEqual([b]);
    // The same node again changes nothing.
    expect(mergeRemote([b], [node(b)], [node(b)])).toEqual({ elements: [b], changed: false });
  });

  it('keeps a local edit that is not written yet', () => {
    const stored = el('1', 4, { x: 4 });
    const editing = el('1', 5, { x: 5 });
    // The previous nodes held v4; the scene moved on to v5 since: it is written next and wins.
    expect(mergeRemote([editing], [node(stored)], [node(stored)])).toEqual({
      elements: [editing],
      changed: false,
    });
  });

  it('takes a newer stored write over a local copy that is written but not back yet', () => {
    // This browser wrote v5 (stored), its nodes still held v1; another browser's later write
    // (v3, a newer HLC) won on the server. The scene tells which elements have unwritten edits:
    // v5 has none, so the stored copy wins whatever its Excalidraw version.
    const before = el('1', 1, { x: 1 });
    const mine = el('1', 5, { x: 5 });
    const theirs = el('1', 3, { versionNonce: 9, x: 3 });
    expect(mergeRemote([mine], [node(theirs)], [node(before)], new Set())).toEqual({
      elements: [theirs],
      changed: true,
    });
    // The page not rebuilt yet (the same nodes as before): nothing new came in, v5 stays.
    expect(mergeRemote([mine], [node(before)], [node(before)], new Set())).toEqual({
      elements: [mine],
      changed: false,
    });
    // An edit not written yet keeps Excalidraw's rule.
    expect(mergeRemote([mine], [node(theirs)], [node(before)], new Set(['1'])).elements).toEqual([
      mine,
    ]);
  });

  it('never takes back an older copy this browser wrote itself', () => {
    // Written v4, then v5 (stored); a page rebuilt from a snapshot between the two holds v4.
    const before = el('1', 1, { x: 1 });
    const older = el('1', 4, { x: 4 });
    const mine = el('1', 5, { x: 5 });
    const own = (e: BoardElement) => e.version === 4;
    expect(mergeRemote([mine], [node(older)], [node(before)], new Set(), own)).toEqual({
      elements: [mine],
      changed: false,
    });
    // Another browser's copy still wins.
    const theirs = el('1', 3, { versionNonce: 9, x: 3 });
    expect(mergeRemote([mine], [node(theirs)], [node(before)], new Set(), own).elements).toEqual([
      theirs,
    ]);
  });

  it('drops an element another browser deleted though this browser wrote it since', () => {
    const before = el('1', 1);
    const mine = el('1', 4, { x: 4 });
    const other = el('2', 1);
    const out = mergeRemote([mine, other], [node(other)], [node(before), node(other)], new Set());
    expect(out).toEqual({ elements: [other], changed: true });
    // Brought back here (an unwritten edit) it stays.
    expect(
      mergeRemote([mine, other], [node(other)], [node(before), node(other)], new Set(['1']))
        .elements,
    ).toEqual([mine, other]);
  });

  it('picks the newest write among two live nodes of one element', () => {
    const v = (ms: number) => `${String(ms).padStart(15, '0')}:00000:dev`;
    const row = (id: string, e: BoardElement, at: number): BoardNode => ({
      id,
      row: {
        id,
        sort_key: e.index,
        block_props: { el: e },
        deleted_at: null,
        field_versions: { 'block_props.el': v(at) },
      },
    });
    const high = el('1', 9, { x: 9 });
    const late = el('1', 2, { x: 2 });
    expect(
      nodesToElements([row(nodeId(B, '1'), high, 1), row(nodeId(B, '1', 1), late, 2)]),
    ).toEqual([late]);
  });

  it('takes the newer copy of an element both have; ties go to the lower nonce', () => {
    const local = el('1', 4, { x: 1 });
    expect(mergeRemote([local], [node(el('1', 5, { x: 2 }))]).elements[0].x).toBe(2);
    expect(mergeRemote([local], [node(el('1', 3, { x: 2 }))])).toEqual({
      elements: [local],
      changed: false,
    });
    const tie = mergeRemote([local], [node({ ...local, versionNonce: 1, x: 3 })]);
    expect(tie.elements[0].x).toBe(3);
  });

  it('drops an element another browser deleted, and keeps local deletions', () => {
    const gone = el('1', 2);
    const deletedHere = el('2', 3, { isDeleted: true });
    const out = mergeRemote([gone, deletedHere], [], [node(gone), node(el('2', 2))]);
    expect(out.elements).toEqual([deletedHere]);
    expect(out.changed).toBe(true);
    // Without the previous nodes nothing local is lost.
    expect(mergeRemote([gone], []).elements).toEqual([gone]);
  });

  it('keeps an element brought back here, and takes one brought back elsewhere', () => {
    const back = el('1', 5);
    const dead: BoardNode = {
      id: nodeId(B, '1'),
      row: { id: nodeId(B, '1'), block_props: { el: el('1', 3) }, deleted_at: '2026-11-07' },
    };
    // Brought back here, not written yet: the old tombstone does not take it away.
    expect(mergeRemote([back], [dead], [dead]).elements).toEqual([back]);
    // Brought back in another browser: its new generation comes in.
    const theirs: BoardNode = { id: nodeId(B, '1', 1), key: 'a1', props: { el: back } };
    expect(mergeRemote([], [dead, theirs], [dead])).toEqual({ elements: [back], changed: true });
  });
});

describe('item images', () => {
  it('names the item an element shows, and one file id per item', () => {
    expect(elementItem(el('1', 1, { customData: { item: ITEM.toUpperCase() } }))).toBe(ITEM);
    expect(elementItem(el('1', 1, { customData: { item: 'nope' } }))).toBeNull();
    expect(elementItem(el('1', 1))).toBeNull();
    expect(itemFileId(ITEM)).toBe(`item-${ITEM}`);
  });

  it('resolves the files the scene lacks from the display cache', () => {
    const image = (id: string, item: string, fileId = itemFileId(item)) =>
      el(id, 1, { type: 'image', fileId, customData: { item } });
    const other = '01920000-0000-7000-8000-0000000000a2';
    const missing = '01920000-0000-7000-8000-0000000000a3';
    const cache = new Map([
      [ITEM, { dataURL: 'data:image/webp;base64,AAA', mimeType: 'image/webp' }],
      [other, { dataURL: 'data:image/jpeg;base64,BBB', mimeType: 'image/jpeg' }],
    ]);
    const files = itemFiles(
      [image('1', ITEM), image('2', ITEM), image('3', other), image('4', missing), el('5', 1)],
      new Set([itemFileId(other)]),
      (item) => cache.get(item) ?? null,
      42,
    );
    expect(files).toEqual([
      {
        id: itemFileId(ITEM),
        dataURL: 'data:image/webp;base64,AAA',
        mimeType: 'image/webp',
        created: 42,
      },
    ]);
  });
});

describe('PageEditor.writeBoard', () => {
  it('writes a scene through the account once, reading the nodes fresh', async () => {
    const { account } = await offlineAccount('01920000-0000-7000-8000-00000000000f');
    await seed(account, [
      { entity: 'collections', row: { id: C, name: 'Trip', deleted_at: null, field_versions: {} } },
    ]);
    const page = () => buildPage({ collectionId: C, blocks: [], places: [], members: [] });
    const editor = new PageEditor(account, C, page);
    await account.write('page_blocks', B, {
      collection_id: C,
      parent_id: null,
      kind: 'board',
      sort_key: 'V',
      block_props: {},
    });
    const a = el('1', 1);
    const first = await editor.writeBoard(B, [a]);
    expect(first.writes).toHaveLength(1);
    // The page passed to the editor is stale (no nodes); the second write still sees the node.
    expect((await editor.writeBoard(B, [a])).writes).toEqual([]);
    const moved = { ...a, version: 2, x: 30 };
    expect((await editor.writeBoard(B, [moved])).writes).toHaveLength(1);
    const row = await account.store.row('page_blocks', nodeId(B, '1'));
    expect(row).toMatchObject({ kind: 'node', parent_id: B, collection_id: C });
    expect((row!.block_props as { el: BoardElement }).el.x).toBe(30);
    await editor.writeBoard(B, [{ ...moved, version: 3, isDeleted: true }]);
    expect((await account.store.row('page_blocks', nodeId(B, '1')))!.deleted_at).not.toBeNull();
    // Board writes are not page undo steps: Excalidraw has its own history.
    expect(editor.canUndo).toBe(false);
  });

  it('recovers a node whose create the server refused: later writes create it', async () => {
    const { account } = await offlineAccount('01920000-0000-7000-8000-00000000000f');
    await seed(account, [
      { entity: 'collections', row: { id: C, name: 'Trip', deleted_at: null, field_versions: {} } },
    ]);
    const editor = new PageEditor(account, C, () =>
      buildPage({ collectionId: C, blocks: [], places: [], members: [] }),
    );
    await account.write('page_blocks', B, {
      collection_id: C,
      parent_id: null,
      kind: 'board',
      sort_key: 'V',
      block_props: {},
    });
    const a = el('1', 1);
    await editor.writeBoard(B, [a]);
    const id = nodeId(B, '1');
    // The server answered invalid: the create is paused in Needs attention.
    const [create] = await account.store.outboxFor('page_blocks', id);
    await account.store.pauseOp(create.clientChangeId, 'invalid', { status: 'invalid' });
    await editor.writeBoard(B, [{ ...a, version: 2, x: 5 }]);
    const ops = (await account.store.outbox({ paused: false })).filter((o) => o.id === id);
    expect(ops).toHaveLength(1);
    expect(ops[0].change.fields).toMatchObject({ collection_id: C, kind: 'node', parent_id: B });
    // Deleted before any create reached the server: a create goes first, so the delete finds
    // its row (a delete of a row the server never had is refused: row not found).
    await account.store.pauseOp(ops[0].clientChangeId, 'invalid', { status: 'invalid' });
    await editor.writeBoard(B, [{ ...a, version: 3, isDeleted: true }]);
    const pending = (await account.store.outbox({ paused: false })).filter((o) => o.id === id);
    expect(pending.map((o) => o.op)).toEqual(['upsert', 'delete']);
    expect(pending[0].change.fields).toMatchObject({
      collection_id: C,
      kind: 'node',
      parent_id: B,
    });
    expect(pending[0].change.fields).not.toHaveProperty('block_props');
  });

  it('deletes a node the server acknowledged but this browser has not pulled with no create write', async () => {
    // The node's create was applied (its op is gone) but no pull brought its row back yet, and
    // another browser may have deleted it since: a create write then would be refused
    // (target_deleted) and land in Needs attention. Only a create the server refused needs one.
    const { account } = await offlineAccount('01920000-0000-7000-8000-00000000000f');
    await seed(account, [
      { entity: 'collections', row: { id: C, name: 'Trip', deleted_at: null, field_versions: {} } },
    ]);
    const editor = new PageEditor(account, C, () =>
      buildPage({ collectionId: C, blocks: [], places: [], members: [] }),
    );
    await account.write('page_blocks', B, {
      collection_id: C,
      parent_id: null,
      kind: 'board',
      sort_key: 'V',
      block_props: {},
    });
    const a = el('1', 1);
    await editor.writeBoard(B, [a]);
    const id = nodeId(B, '1');
    // The server applied the create: the op is acknowledged and removed.
    for (const op of await account.store.outboxFor('page_blocks', id)) {
      await account.store.removeOp(op.clientChangeId);
    }
    expect(await account.store.base('page_blocks', id)).toBeNull();
    await editor.writeBoard(B, [{ ...a, version: 2, isDeleted: true }]);
    const pending = await account.store.outboxFor('page_blocks', id);
    expect(pending.map((o) => o.op)).toEqual(['delete']);
  });

  it('brings a deleted element back under a fresh node, so it lasts after a reload', async () => {
    const { account } = await offlineAccount('01920000-0000-7000-8000-00000000000f');
    await seed(account, [
      { entity: 'collections', row: { id: C, name: 'Trip', deleted_at: null, field_versions: {} } },
    ]);
    const editor = new PageEditor(account, C, () =>
      buildPage({ collectionId: C, blocks: [], places: [], members: [] }),
    );
    await account.write('page_blocks', B, {
      collection_id: C,
      parent_id: null,
      kind: 'board',
      sort_key: 'V',
      block_props: {},
    });
    const reload = async () =>
      nodesToElements(
        buildPage({
          collectionId: C,
          blocks: await account.store.rows('page_blocks'),
          places: [],
          members: [],
        }).boards.get(B)!,
      );
    const a = el('1', 1);
    await editor.writeBoard(B, [a]);
    await editor.writeBoard(B, [{ ...a, version: 2, isDeleted: true }]);
    expect(await reload()).toEqual([]);
    // Excalidraw's undo: live again, a higher version.
    const back = { ...a, version: 3, x: 5 };
    const out = await editor.writeBoard(B, [back]);
    expect(out.writes).toEqual([expect.objectContaining({ id: nodeId(B, '1', 1) })]);
    expect(await reload()).toEqual([back]);
    // Written again, it goes to the same live node; deleted and back once more, a third one.
    await editor.writeBoard(B, [{ ...back, version: 4 }]);
    expect((await editor.writeBoard(B, [{ ...back, version: 5, isDeleted: true }])).writes).toEqual(
      [{ op: 'delete', id: nodeId(B, '1', 1) }],
    );
    await editor.writeBoard(B, [{ ...back, version: 6 }]);
    expect((await account.store.row('page_blocks', nodeId(B, '1', 2)))?.deleted_at).toBeNull();
    expect((await reload()).map((e) => e.version)).toEqual([6]);
  });
});
