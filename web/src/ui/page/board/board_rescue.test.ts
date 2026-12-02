// vitest:board_rescue (round 2, 2026-11-29, the search-capture agent's probe in Firefox): what was
// typed or moved on a board in the 300 ms before a reload or a closed tab survives. Firefox drops
// an IndexedDB write started as the page goes, so the board keeps its unstored edits in
// localStorage then (data/drafts.ts rescue) and takes them back on the next load, after a sync:
// - BoardSync.unsaved lists the edits not stored yet (waiting, or in a write that may not finish),
//   each with the stored copy it was made from;
// - takeBack takes one back only when nothing stored it since, or it was made after what is
//   stored now: a newer edit from another device is never overwritten, and an element deleted
//   elsewhere comes back only when the rescued edit came after the delete.
import { describe, expect, it, vi } from 'vitest';
import { nodeId, type BoardElement, type BoardNode } from '@/core/page/board';
import { BoardSync, readRescue, takeBack, type RescuedEdit } from './scene';

const B = '01920000-0000-7000-8000-0000000000b1';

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
  updated: 1_000 + version,
  ...extra,
});

const node = (e: BoardElement, deletedAt: string | null = null): BoardNode => ({
  id: nodeId(B, e.id),
  key: e.index,
  props: { el: e },
  ...(deletedAt
    ? { row: { id: nodeId(B, e.id), deleted_at: deletedAt, block_props: { el: e } } }
    : {}),
});

const copy = (e: BoardElement) => `${e.version}:${e.versionNonce ?? 0}:${e.isDeleted ? 1 : 0}`;
const edit = (e: BoardElement, from: BoardElement | null): RescuedEdit => ({
  el: e,
  base: from ? { node: nodeId(B, from.id), copy: copy(from) } : null,
});

describe('BoardSync.unsaved', () => {
  it('lists the edits waiting to be written, with the stored copy each was made from', () => {
    const a = el('a', 1);
    const b = el('b', 1);
    const sync = new BoardSync([node(a), node(b)], {
      write: vi.fn(async () => undefined),
      apply: vi.fn(),
      throttleMs: 10_000,
    });
    const moved = el('a', 2, { y: 30 });
    const fresh = el('c', 1);
    const gone = el('d', 2, { isDeleted: true });
    sync.change([moved, b, fresh, gone]);
    expect(sync.unsaved()).toEqual([edit(moved, a), edit(fresh, null)]);
  });

  it('keeps an edit whose write has not finished, and drops it once it is stored', async () => {
    const a = el('a', 1);
    let finish: () => void = () => undefined;
    const sync = new BoardSync([node(a)], {
      write: vi.fn(() => new Promise<void>((r) => (finish = r))),
      apply: vi.fn(),
    });
    const moved = el('a', 2, { y: 30 });
    sync.change([moved]);
    const writing = sync.flush();
    // The page goes while the write is in flight: it may never finish.
    expect(sync.unsaved()).toEqual([edit(moved, a)]);
    finish();
    await writing;
    expect(sync.unsaved()).toEqual([]);
  });
});

describe('takeBack', () => {
  it('takes back an edit nothing stored since, and a new element', () => {
    const a = el('a', 1);
    const moved = el('a', 2, { y: 30 });
    const fresh = el('c', 1);
    expect(takeBack([edit(moved, a), edit(fresh, null)], [node(a)])).toEqual([
      { el: moved, over: a },
      { el: fresh, over: null },
    ]);
  });

  it('leaves an edit that was stored after all', () => {
    const a = el('a', 1);
    const moved = el('a', 2, { y: 30 });
    expect(takeBack([edit(moved, a)], [node(moved)])).toEqual([]);
  });

  it('never overwrites an edit another device made after it', () => {
    const a = el('a', 1);
    const mine = el('a', 4, { y: 30, updated: 5_000 });
    // The phone moved it later, from the same stored copy (a lower version, a later time).
    const theirs = el('a', 2, { x: 90, updated: 9_000 });
    expect(takeBack([edit(mine, a)], [node(theirs)])).toEqual([]);
  });

  it('takes back an edit made after the stored copy changed (its own earlier write)', () => {
    const a = el('a', 1);
    const between = el('a', 2, { y: 10, updated: 4_000 });
    const mine = el('a', 3, { y: 30, updated: 5_000 });
    expect(takeBack([edit(mine, a)], [node(between)])).toEqual([{ el: mine, over: between }]);
  });

  it('brings back an element deleted elsewhere only when the edit came after the delete', () => {
    const a = el('a', 1);
    const mine = el('a', 2, { y: 30, updated: Date.parse('2026-11-29T10:00:05Z') });
    const later = node(a, '2026-11-29T10:05:00Z');
    const earlier = node(a, '2026-11-29T10:00:01Z');
    expect(takeBack([edit(mine, a)], [later])).toEqual([]);
    expect(takeBack([edit(mine, a)], [earlier])).toEqual([{ el: mine, over: null }]);
    // A delete rescued over a stored element is taken back; one of nothing stored is not.
    const del = el('a', 2, { isDeleted: true });
    expect(takeBack([edit(del, a)], [node(a)])).toEqual([{ el: del, over: a }]);
    expect(takeBack([edit(del, a)], [])).toEqual([]);
  });
});

describe('readRescue', () => {
  it('reads what was kept, and nothing that is not a rescue', () => {
    const a = el('a', 1);
    const kept = {
      edits: [edit(el('a', 2), a)],
      view: { to: { x: 10, y: 20, zoom: 1 }, base: null },
    };
    expect(readRescue(JSON.stringify(kept))).toEqual(kept);
    expect(readRescue('{"edits":[{"el":{"id":3}}]}')).toBeNull();
    expect(readRescue('Tile workshop')).toBeNull();
  });
});
