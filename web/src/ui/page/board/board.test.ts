// vitest:board, the board UI's half (WP-10.16, ADR-0013 §3): what sits between Excalidraw and the
// page editor, without Excalidraw itself. The live scene is written as node blocks a moment after
// it changes (and at once when the pointer lifts), only when an element's version moved; remote
// nodes merge in without clobbering a local edit, and wait while the user drags or types; library
// items become linked image elements; pasted and dropped images are refused (the web uploads
// nothing); a point on the screen finds the item under it; the board's view survives a resize.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { offlineAccount, seed } from '../../../test/account';
import {
  itemFileId,
  nodeElement,
  nodeId,
  nodesToElements,
  sceneToWrites,
  storableElement,
  type BoardElement,
  type BoardNode,
} from '@/core/page/board';
import { PageEditor } from '@/core/page/editor';
import { buildPage } from '@/core/page/model';
import { pictureFiles, pictureKey, picturesToMake, type ItemPicture } from './files';
import {
  BoardSync,
  CARD_ASPECT,
  RETRY_MS,
  ITEM_SIZE,
  boardView,
  clientToScene,
  freeSpot,
  gridSpacing,
  imageRefusal,
  itemAt,
  itemElement,
  placeItems,
  sceneSignature,
  scrollFor,
  selectedItem,
  viewOf,
} from './scene';

const C = '01920000-0000-7000-8000-0000000000c1';
const B = '01920000-0000-7000-8000-0000000000b1';
const ITEM = '01920000-0000-7000-8000-0000000000a1';
const ITEM2 = '01920000-0000-7000-8000-0000000000a2';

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
  angle: 0,
  isDeleted: false,
  ...extra,
});

const node = (e: BoardElement): BoardNode => ({
  id: nodeId(B, e.id),
  key: e.index,
  props: { el: e },
});

/** A fake editor's writeBoard: records each scene and keeps the nodes it would hold. */
function fakeBoard(initial: BoardNode[] = []) {
  let nodes = initial;
  const scenes: BoardElement[][] = [];
  const write = vi.fn(async (elements: readonly BoardElement[]) => {
    scenes.push([...elements]);
    const out = sceneToWrites(nodes, elements, { collectionId: C, boardId: B });
    const byId = new Map(nodes.map((n) => [n.id, n]));
    for (const w of out.writes) {
      if (w.op === 'delete') byId.delete(w.id);
      else {
        const was = byId.get(w.id);
        const props = { ...(was?.props ?? {}), ...(w.fields.block_props as object) };
        const key = 'sort_key' in w.fields ? (w.fields.sort_key as string | null) : was?.key;
        byId.set(w.id, { id: w.id, key, props });
      }
    }
    nodes = [...byId.values()];
    return out;
  });
  return { write, scenes, nodes: () => nodes };
}

describe('BoardSync writes', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('starts from the nodes and writes nothing until an element changes', async () => {
    const a = el('1', 2);
    const board = fakeBoard([node(a)]);
    const apply = vi.fn();
    const sync = new BoardSync([node(a)], { write: board.write, apply });
    expect(sync.elements()).toEqual([a]);
    // Excalidraw reports selection and scrolling with the same elements: no write.
    sync.change([a]);
    sync.change([{ ...a }]);
    await vi.advanceTimersByTimeAsync(1000);
    expect(board.write).not.toHaveBeenCalled();
    expect(apply).not.toHaveBeenCalled();
  });

  it('writes a changed scene once per 300 ms while it keeps changing', async () => {
    const board = fakeBoard();
    const sync = new BoardSync([], { write: board.write, apply: vi.fn() });
    const a = el('1', 1);
    sync.change([a]);
    sync.change([{ ...a, version: 2, x: 5 }]);
    await vi.advanceTimersByTimeAsync(299);
    expect(board.write).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(board.write).toHaveBeenCalledTimes(1);
    expect(board.scenes[0]).toEqual([{ ...a, version: 2, x: 5 }]);
    sync.change([{ ...a, version: 3, x: 9 }]);
    await vi.advanceTimersByTimeAsync(300);
    expect(board.write).toHaveBeenCalledTimes(2);
    expect(nodesToElements(board.nodes())).toEqual([{ ...a, version: 3, x: 9 }]);
  });

  it('writes at once when the pointer lifts, and not again for the same scene', async () => {
    const board = fakeBoard();
    const sync = new BoardSync([], { write: board.write, apply: vi.fn() });
    sync.setBusy(true);
    sync.change([el('1', 1)]);
    sync.setBusy(false);
    await vi.advanceTimersByTimeAsync(0);
    expect(board.write).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1000);
    expect(board.write).toHaveBeenCalledTimes(1);
  });

  it('waits for a write in flight, then writes what changed meanwhile', async () => {
    let release!: () => void;
    const write = vi.fn<(els: readonly BoardElement[]) => Promise<void>>(
      () => new Promise<void>((resolve) => (release = resolve)),
    );
    const sync = new BoardSync([], { write, apply: vi.fn() });
    sync.change([el('1', 1)]);
    await vi.advanceTimersByTimeAsync(300);
    expect(write).toHaveBeenCalledTimes(1);
    sync.change([el('1', 2)]);
    await vi.advanceTimersByTimeAsync(600);
    expect(write).toHaveBeenCalledTimes(1);
    release();
    await vi.advanceTimersByTimeAsync(0);
    expect(write).toHaveBeenCalledTimes(2);
    expect(write.mock.calls[1][0]).toEqual([el('1', 2)]);
  });

  it('sends deleted elements, so their nodes are tombstoned', async () => {
    const a = el('1', 1);
    const board = fakeBoard([node(a)]);
    const sync = new BoardSync([node(a)], { write: board.write, apply: vi.fn() });
    sync.change([{ ...a, version: 2, isDeleted: true }]);
    await sync.flush();
    expect(board.nodes()).toEqual([]);
  });

  it('tries a failed write again on its own, without waiting for another change', async () => {
    let fail = true;
    const write = vi.fn(async () => {
      if (fail) throw new Error('offline');
    });
    const sync = new BoardSync([], { write, apply: vi.fn() });
    sync.change([el('1', 1)]);
    await vi.advanceTimersByTimeAsync(300);
    expect(write).toHaveBeenCalledTimes(1);
    expect(sync.pending).toBe(true);
    fail = false;
    await vi.advanceTimersByTimeAsync(RETRY_MS[0]);
    expect(write).toHaveBeenCalledTimes(2);
    expect(sync.pending).toBe(false);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(write).toHaveBeenCalledTimes(2);
  });

  it('backs off between tries, gives up after a few, and starts again with the next change', async () => {
    const write = vi.fn(async () => {
      throw new Error('offline');
    });
    const sync = new BoardSync([], { write, apply: vi.fn() });
    sync.change([el('1', 1)]);
    await vi.advanceTimersByTimeAsync(300);
    await vi.advanceTimersByTimeAsync(RETRY_MS[0] - 1);
    expect(write).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(write).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(write).toHaveBeenCalledTimes(1 + RETRY_MS.length);
    sync.change([el('1', 2)]);
    await vi.advanceTimersByTimeAsync(300 + RETRY_MS[0]);
    expect(write).toHaveBeenCalledTimes(3 + RETRY_MS.length);
  });

  it('says once when an element is too large to store', async () => {
    let skipped = ['big'];
    const write = vi.fn(async () => ({ writes: [], skipped }));
    const onSkipped = vi.fn();
    const sync = new BoardSync([], { write, apply: vi.fn(), onSkipped });
    sync.change([el('big', 1)]);
    await vi.advanceTimersByTimeAsync(300);
    expect(onSkipped).toHaveBeenCalledWith(['big']);
    // Typed on, still too large: not said again.
    sync.change([el('big', 2)]);
    await vi.advanceTimersByTimeAsync(300);
    expect(onSkipped).toHaveBeenCalledTimes(1);
    // Made shorter, then too large again: said again.
    skipped = [];
    sync.change([el('big', 3)]);
    await vi.advanceTimersByTimeAsync(300);
    skipped = ['big'];
    sync.change([el('big', 4)]);
    await vi.advanceTimersByTimeAsync(300);
    expect(onSkipped).toHaveBeenCalledTimes(2);
  });

  it('flushes what is pending when it closes', async () => {
    const board = fakeBoard();
    const sync = new BoardSync([], { write: board.write, apply: vi.fn() });
    sync.change([el('1', 1)]);
    await sync.close();
    expect(board.write).toHaveBeenCalledTimes(1);
    sync.change([el('1', 2)]);
    await vi.advanceTimersByTimeAsync(1000);
    expect(board.write).toHaveBeenCalledTimes(1);
  });
});

describe('BoardSync remote nodes', () => {
  it('merges a remote element without losing a local one, and applies it', () => {
    const shared = el('1', 1);
    const apply = vi.fn();
    const sync = new BoardSync([node(shared)], { write: vi.fn(async () => {}), apply });
    const mine = el('2', 1, { index: 'a9' });
    sync.change([shared, mine]);
    const theirs = el('3', 1, { index: 'a5' });
    expect(sync.remote([node(shared), node(theirs)])).toBe(true);
    expect(apply).toHaveBeenCalledTimes(1);
    expect(apply.mock.calls[0][0].map((e: BoardElement) => e.id)).toEqual(['1', '3', '2']);
    expect(sync.elements().map((e) => e.id)).toEqual(['1', '3', '2']);
  });

  it('ignores its own writes coming back', () => {
    const apply = vi.fn();
    const sync = new BoardSync([], { write: vi.fn(async () => {}), apply });
    const a = el('1', 3);
    sync.change([a]);
    // The page rebuilt from the rows the write made: the same versions.
    expect(sync.remote([node(a)])).toBe(false);
    // An older copy (a write still on its way) does not undo a newer local edit.
    sync.change([{ ...a, version: 4, x: 50 }]);
    expect(sync.remote([node(a)])).toBe(false);
    expect(apply).not.toHaveBeenCalled();
    expect(sync.elements()[0].x).toBe(50);
  });

  it('holds remote changes while the user drags or types, and applies them after', () => {
    const a = el('1', 1);
    const apply = vi.fn();
    const sync = new BoardSync([node(a)], { write: vi.fn(async () => {}), apply });
    sync.setBusy(true);
    sync.change([{ ...a, version: 2, x: 30 }]);
    expect(sync.remote([node(a), node(el('2', 1))])).toBe(false);
    expect(apply).not.toHaveBeenCalled();
    sync.setBusy(false);
    expect(apply).toHaveBeenCalledTimes(1);
    const shown = apply.mock.calls[0][0] as BoardElement[];
    expect(shown.map((e) => [e.id, e.x])).toEqual([
      ['1', 30],
      ['2', 0],
    ]);
  });

  it('shows a newer remote write of an element whose own write is stored but not back yet', async () => {
    const a = el('1', 1);
    const apply = vi.fn();
    const sync = new BoardSync([node(a)], { write: vi.fn(async () => {}), apply });
    const mine = { ...a, version: 5, x: 50 };
    sync.change([mine]);
    await sync.flush();
    // The page not rebuilt yet: the old nodes again change nothing.
    expect(sync.remote([node(a)])).toBe(false);
    expect(sync.elements()).toEqual([mine]);
    // Another browser's later write won on the server (a lower Excalidraw version): it shows.
    const theirs = { ...a, version: 3, versionNonce: 9, x: 99 };
    expect(sync.remote([node(theirs)])).toBe(true);
    expect(sync.elements()).toEqual([theirs]);
    expect(sync.pending).toBe(false);
  });

  it('keeps its newer write when a late page brings back its own older write', async () => {
    const a = el('1', 1);
    const b = el('2', 1);
    const board = fakeBoard([node(a), node(b)]);
    const sync = new BoardSync([node(a), node(b)], { write: board.write, apply: vi.fn() });
    const v5 = { ...a, version: 5, x: 5 };
    sync.change([v5, b]);
    await sync.flush();
    const v6 = { ...a, version: 6, x: 6 };
    sync.change([v6, b]);
    await sync.flush();
    // An edit not written yet, then a page rebuilt from a snapshot taken between the two writes.
    const b2 = { ...b, version: 2, x: 2 };
    sync.change([v6, b2]);
    sync.remote([node(v5), node(b)]);
    expect(sync.elements()).toEqual([v6, b2]);
    await sync.flush();
    expect(nodesToElements(board.nodes())).toEqual([v6, b2]);
  });

  it('drops an element another browser deleted after this browser wrote it', async () => {
    const a = el('1', 1);
    const b = el('2', 1);
    const sync = new BoardSync([node(a), node(b)], {
      write: vi.fn(async () => {}),
      apply: vi.fn(),
    });
    sync.change([{ ...a, version: 4, x: 4 }, b]);
    await sync.flush();
    expect(sync.remote([node(b)])).toBe(true);
    expect(sync.elements()).toEqual([b]);
  });

  it('drops an element another browser deleted', () => {
    const a = el('1', 1);
    const b = el('2', 1);
    const apply = vi.fn();
    const sync = new BoardSync([node(a), node(b)], { write: vi.fn(async () => {}), apply });
    expect(sync.remote([node(a)])).toBe(true);
    expect(sync.elements()).toEqual([a]);
  });

  it('keeps an element brought back by undo while its delete was being written', async () => {
    const a = el('1', 1);
    const board = fakeBoard([node(a)]);
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const write = vi.fn(async (els: readonly BoardElement[]) => {
      if (write.mock.calls.length === 1) await gate;
      return board.write(els);
    });
    const apply = vi.fn();
    const sync = new BoardSync([node(a)], { write, apply });
    sync.change([{ ...a, version: 2, isDeleted: true }]);
    const tombstone = sync.flush();
    // ⌘Z before the page comes back rebuilt without the element.
    const back = { ...a, version: 3, versionNonce: 7 };
    sync.change([back]);
    release();
    await tombstone;
    expect(sync.remote(board.nodes())).toBe(false);
    expect(sync.elements()).toEqual([back]);
    await sync.close();
    expect(nodesToElements(board.nodes())).toEqual([back]);
  });

  it('writes a local edit made before a remote merge', async () => {
    vi.useFakeTimers();
    const a = el('1', 1);
    const board = fakeBoard([node(a)]);
    const sync = new BoardSync([node(a)], { write: board.write, apply: vi.fn() });
    sync.change([{ ...a, version: 2, x: 7 }]);
    sync.remote([node(a), node(el('2', 1))]);
    await vi.advanceTimersByTimeAsync(300);
    expect(nodesToElements(board.nodes()).find((e) => e.id === '1')?.x).toBe(7);
    vi.useRealTimers();
  });
});

describe('BoardSync with the page editor', () => {
  it('keeps a scene through writes, a delete and a re-add, as a reload reads it', async () => {
    const { account } = await offlineAccount('01920000-0000-7000-8000-00000000000f');
    await seed(account, [
      { entity: 'collections', row: { id: C, name: 'Trip', deleted_at: null, field_versions: {} } },
    ]);
    const page = async () =>
      buildPage({
        collectionId: C,
        blocks: await account.store.rows('page_blocks'),
        places: [],
        members: [],
      });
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
    const write = vi.fn((els: readonly BoardElement[]) => editor.writeBoard(B, els));
    const sync = new BoardSync([], { write, apply: vi.fn() });
    const note = el('n', 1, { index: 'a1', backgroundColor: '#ffec99' });
    const image = itemElement(ITEM, 1.5, { x: 100, y: 100 }, { id: 'i', seed: 7, now: 1 });
    sync.change([note, { ...image, index: 'a2' }]);
    await sync.flush();
    const reload = async () => nodesToElements((await page()).boards.get(B) ?? []);
    expect((await reload()).map((e) => e.id)).toEqual(['n', 'i']);
    // Moved, then deleted, then brought back by Excalidraw's undo.
    sync.change([
      { ...note, version: 2, x: 40 },
      { ...image, index: 'a2' },
    ]);
    await sync.flush();
    expect((await reload()).find((e) => e.id === 'n')?.x).toBe(40);
    sync.change([
      { ...note, version: 3, x: 40, isDeleted: true },
      { ...image, index: 'a2' },
    ]);
    await sync.flush();
    expect((await reload()).map((e) => e.id)).toEqual(['i']);
    sync.change([
      { ...note, version: 4, x: 40 },
      { ...image, index: 'a2' },
    ]);
    await sync.flush();
    const back = await reload();
    expect(back.map((e) => e.id)).toEqual(['n', 'i']);
    expect(back.find((e) => e.id === 'i')?.customData).toEqual({ item: ITEM, aspect: 1.5 });
    // A second browser opening the board sees the same scene.
    const other = new BoardSync((await page()).boards.get(B) ?? [], {
      write: vi.fn(async () => {}),
      apply: vi.fn(),
    });
    expect(other.elements()).toEqual(back);
  });
});

describe('item elements', () => {
  it('are images linked to the item, drawn from its file, sized from the asset', () => {
    const e = itemElement(ITEM.toUpperCase(), 2, { x: 0, y: 0 }, { id: 'x1', seed: 42, now: 9 });
    expect(e).toMatchObject({
      id: 'x1',
      type: 'image',
      fileId: itemFileId(ITEM),
      customData: { item: ITEM },
      status: 'saved',
      version: 1,
      isDeleted: false,
      seed: 42,
      updated: 9,
      angle: 0,
      scale: [1, 1],
    });
    expect(e.width).toBe(ITEM_SIZE);
    expect(e.height).toBe(ITEM_SIZE / 2);
    // Centred on the point.
    expect(e.x).toBe(-ITEM_SIZE / 2);
    expect(e.y).toBe(-ITEM_SIZE / 4);
    // A tall picture keeps its long side at the same size.
    const tall = itemElement(ITEM, 0.5, { x: 0, y: 0 }, { id: 'x2', seed: 1, now: 1 });
    expect([tall.width, tall.height]).toEqual([ITEM_SIZE / 2, ITEM_SIZE]);
    // No picture: the item's card, at the card's shape; extremes are clamped.
    const card = itemElement(ITEM, null, { x: 0, y: 0 }, { id: 'x3', seed: 1, now: 1 });
    expect(card.width / card.height).toBeCloseTo(CARD_ASPECT);
    const strip = itemElement(ITEM, 40, { x: 0, y: 0 }, { id: 'x4', seed: 1, now: 1 });
    expect(strip.width / strip.height).toBeLessThanOrEqual(4);
  });

  it('are stored as nodes like any element', () => {
    const e = itemElement(ITEM, 1, { x: 10, y: 10 }, { id: 'x1', seed: 3, now: 1 });
    expect(storableElement(e)).toEqual(e);
    const [w] = sceneToWrites([], [e], { collectionId: C, boardId: B }).writes;
    expect(w).toMatchObject({ op: 'write', id: nodeId(B, 'x1') });
    if (w?.op !== 'write') throw new Error('expected a write');
    const stored: BoardNode = { id: 'n', props: w.fields.block_props as Record<string, unknown> };
    expect(nodeElement(stored)).toEqual(e);
  });

  it('are laid out in a grid centred where they land', () => {
    const els = placeItems(
      [
        { itemId: ITEM, aspect: 1 },
        { itemId: ITEM2, aspect: 1 },
        { itemId: ITEM, aspect: 1 },
      ],
      { x: 500, y: 300 },
      { now: 1, random: () => 0.5, id: (i) => `e${i}` },
    );
    expect(els.map((e) => e.id)).toEqual(['e0', 'e1', 'e2']);
    const left = Math.min(...els.map((e) => e.x));
    const right = Math.max(...els.map((e) => e.x + e.width));
    const top = Math.min(...els.map((e) => e.y));
    const bottom = Math.max(...els.map((e) => e.y + e.height));
    expect((left + right) / 2).toBeCloseTo(500);
    expect((top + bottom) / 2).toBeCloseTo(300);
    // Two columns: the third goes under the first.
    expect(els[2].x).toBe(els[0].x);
    expect(els[2].y).toBeGreaterThan(els[0].y + els[0].height);
    // None overlap.
    expect(els[1].x).toBeGreaterThan(els[0].x + els[0].width);
  });
});

describe('picked items', () => {
  it('fan out from the middle of the view instead of stacking', () => {
    const at = { x: 100, y: 100 };
    expect(freeSpot([], at)).toEqual(at);
    const first = itemElement(ITEM, 1, at, { id: 'a', seed: 1, now: 1 });
    expect(freeSpot([first], at)).toEqual({ x: 136, y: 136 });
    const second = itemElement(ITEM2, 1, { x: 136, y: 136 }, { id: 'b', seed: 1, now: 1 });
    expect(freeSpot([first, second], at)).toEqual({ x: 172, y: 172 });
    expect(freeSpot([{ ...first, isDeleted: true }], at)).toEqual(at);
  });
});

describe('the item under a point', () => {
  const image = (id: string, item: string, extra: Partial<BoardElement> = {}) =>
    el(id, 1, {
      type: 'image',
      x: 0,
      y: 0,
      width: 100,
      height: 50,
      customData: { item },
      ...extra,
    });

  it('is the topmost live element that names one, rotation included', () => {
    const els = [image('1', ITEM), image('2', ITEM2, { x: 50 })];
    expect(itemAt(els, { x: 75, y: 25 })).toBe(ITEM2);
    expect(itemAt(els, { x: 25, y: 25 })).toBe(ITEM);
    expect(itemAt(els, { x: 200, y: 25 })).toBeNull();
    expect(itemAt([image('1', ITEM, { isDeleted: true })], { x: 25, y: 25 })).toBeNull();
    expect(itemAt([el('3', 1, { width: 100, height: 100 })], { x: 5, y: 5 })).toBeNull();
    // Turned a quarter: 100 wide becomes 100 tall around its centre (50, 25).
    const turned = [image('1', ITEM, { angle: Math.PI / 2 })];
    expect(itemAt(turned, { x: 50, y: 70 })).toBe(ITEM);
    expect(itemAt(turned, { x: 95, y: 25 })).toBeNull();
  });

  it('is the one selected, when a single linked element is', () => {
    const els = [image('1', ITEM), image('2', ITEM2), el('3', 1)];
    expect(selectedItem(els, { '2': true })).toBe(ITEM2);
    expect(selectedItem(els, { '1': true, '2': true })).toBeNull();
    expect(selectedItem(els, { '3': true })).toBeNull();
    expect(selectedItem(els, {})).toBeNull();
  });
});

describe('screen and scene', () => {
  const app = { offsetLeft: 100, offsetTop: 50, scrollX: 20, scrollY: -10, zoom: 2 };

  it('maps a pointer to the scene', () => {
    expect(clientToScene({ clientX: 140, clientY: 70 }, app)).toEqual({ x: 0, y: 20 });
  });

  it('keeps the point at the centre of the view when the board changes size', () => {
    const view = viewOf({ ...app, width: 400, height: 300 });
    expect(view).toEqual({ x: 80, y: 85, zoom: 2 });
    const big = scrollFor(view, { width: 1600, height: 1000 });
    expect(viewOf({ ...big, zoom: 2, width: 1600, height: 1000 })).toEqual(view);
  });

  it('keeps the dot grid readable at any zoom', () => {
    expect(gridSpacing(1)).toBe(20);
    expect(gridSpacing(2)).toBe(40);
    expect(gridSpacing(0.1)).toBe(16);
    expect(gridSpacing(30)).toBeLessThanOrEqual(48);
    expect(gridSpacing(Number.NaN)).toBe(20);
  });

  it('reads a saved view only when it is whole', () => {
    expect(boardView({ view: { x: 1, y: 2, zoom: 1.5 } })).toEqual({ x: 1, y: 2, zoom: 1.5 });
    expect(boardView({ view: { x: 1, y: 2, zoom: 99 } })).toEqual({ x: 1, y: 2, zoom: 30 });
    expect(boardView({ view: { x: 1, y: 'a', zoom: 1 } })).toBeNull();
    expect(boardView({})).toBeNull();
  });
});

describe('images from outside', () => {
  const clip = (files: { type: string }[], text: Record<string, string> = {}) => ({
    files: files as unknown as FileList,
    items: [
      ...files.map((f) => ({ kind: 'file', type: f.type })),
      ...Object.keys(text).map((type) => ({ kind: 'string', type })),
    ] as unknown as DataTransferItemList,
    types: [...(files.length ? ['Files'] : []), ...Object.keys(text)],
    getData: (type: string) => text[type] ?? '',
  });

  it('are refused when pasted or dropped as files, or as SVG markup', () => {
    expect(imageRefusal(clip([{ type: 'image/png' }]))).toBe(true);
    expect(imageRefusal(clip([{ type: 'application/pdf' }]))).toBe(true);
    expect(imageRefusal(clip([], { 'text/plain': '  <svg viewBox="0 0 1 1"></svg> ' }))).toBe(true);
  });

  it('let text and copied board elements through', () => {
    expect(imageRefusal(clip([], { 'text/plain': 'Lisbon' }))).toBe(false);
    expect(
      imageRefusal(clip([], { 'text/plain': '{"type":"excalidraw/clipboard","elements":[]}' })),
    ).toBe(false);
    expect(imageRefusal(null)).toBe(false);
  });
});

describe('scene signatures', () => {
  it('move with any version or nonce, not with order-free noise', () => {
    const a = el('1', 1);
    const b = el('2', 1);
    expect(sceneSignature([a, b])).toBe(sceneSignature([{ ...a }, { ...b }]));
    expect(sceneSignature([a, b])).not.toBe(sceneSignature([a, { ...b, version: 2 }]));
    expect(sceneSignature([a, b])).not.toBe(sceneSignature([a, { ...b, versionNonce: 1 }]));
    expect(sceneSignature([a])).not.toBe(sceneSignature([a, b]));
    // A sum would miss this: one element up by two, another down... versions only rise, but
    // a merged scene can swap an element for another of the same total.
    expect(sceneSignature([el('1', 3), el('2', 1)])).not.toBe(
      sceneSignature([el('1', 1), el('2', 3)]),
    );
  });
});

describe('item pictures', () => {
  const item = { id: ITEM, type: 'image', title: 'Tram', updated_at: '2026-11-01' };
  const asset = (sha: string) => ({
    id: `a-${sha}`,
    item_id: ITEM,
    role: 'thumbnail',
    state: 'uploaded',
    deleted_at: null,
    mime: 'image/png',
    sha256: sha,
    bucket: 'b',
    storage_path: `p/${sha}`,
  });
  const pic = (key: string, dataURL = `data:image/png;base64,${key}`): ItemPicture => ({
    key,
    dataURL,
    mimeType: 'image/png',
    aspect: 1,
  });
  const image = (id: string, it = ITEM, extra: Partial<BoardElement> = {}) =>
    el(id, 1, { type: 'image', customData: { item: it }, fileId: itemFileId(it), ...extra });

  it('are keyed by the picture, so a new one (or a new title on a card) is made again', () => {
    const one = pictureKey(ITEM, item, [asset('aa')]);
    expect(pictureKey(ITEM, item, [asset('aa')])).toBe(one);
    expect(pictureKey(ITEM, item, [asset('bb')])).not.toBe(one);
    const card = pictureKey(ITEM, item, []);
    expect(pictureKey(ITEM, { ...item, title: 'Bus', updated_at: '2026-11-02' }, [])).not.toBe(
      card,
    );
    expect(pictureKey(ITEM, undefined, undefined)).not.toBe(card);
  });

  it('are asked for when missing or out of date, once per picture', () => {
    const keyOf = vi.fn((it: string) => (it === ITEM ? 'k2' : 'k1'));
    const els = [image('1'), image('2'), image('3', ITEM2), image('4', ITEM2, { isDeleted: true })];
    const held = new Map([[ITEM, pic('k1')]]);
    expect(picturesToMake(els, held, new Set(), keyOf)).toEqual([
      { item: ITEM, key: 'k2' },
      { item: ITEM2, key: 'k1' },
    ]);
    expect(picturesToMake(els, held, new Set([`${ITEM}|k2`]), keyOf)).toEqual([
      { item: ITEM2, key: 'k1' },
    ]);
    held.set(ITEM, pic('k2'));
    held.set(ITEM2, pic('k1'));
    expect(picturesToMake(els, held, new Set(), keyOf)).toEqual([]);
  });

  it('replace the file the board shows when the picture changed', () => {
    const files: Record<string, { dataURL: string }> = {
      [itemFileId(ITEM)]: { dataURL: 'data:image/png;base64,old' },
      [itemFileId(ITEM2)]: { dataURL: 'data:image/png;base64,same' },
    };
    const held = new Map([
      [ITEM, pic('k2', 'data:image/png;base64,new')],
      [ITEM2, pic('k1', 'data:image/png;base64,same')],
    ]);
    const els = [image('1'), image('2', ITEM2), image('3')];
    const out = pictureFiles(els, files, held, 5);
    expect(out.stale).toEqual([itemFileId(ITEM)]);
    expect(out.add).toEqual([
      {
        id: itemFileId(ITEM),
        dataURL: 'data:image/png;base64,new',
        mimeType: 'image/png',
        created: 5,
      },
    ]);
    // Nothing held yet for an item: nothing to add (its placeholder shows).
    expect(pictureFiles([image('9', ITEM2)], {}, new Map(), 5)).toEqual({ add: [], stale: [] });
  });
});
