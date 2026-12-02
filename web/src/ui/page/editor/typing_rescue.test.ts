// @vitest-environment jsdom
// vitest:typing_rescue (round 2 review, 2026-11-29): typing just before a reload or a closed tab
// was lost, because Firefox drops an IndexedDB write started as the page goes and the editors
// saved 400 or 450 ms after the last key. As the page goes, every editor's typing not stored yet
// is kept in localStorage at once (data/drafts.ts rescue); the next load takes it back after a
// sync, and only where nothing newer was stored since.
import 'fake-indexeddb/auto';
import { IDBKeyRange } from 'fake-indexeddb';
import { uuid7 } from '@saver/extension/sync/hlc';
import { leaves } from '@saver/extension/sync/merge';
import { afterEach, describe, expect, it } from 'vitest';
import { Organizer } from '@/core/organize';
import { WebLocalDB } from '@/prefs/db';
import { offlineAccount } from '@/test/account';
import {
  keepTyping,
  readTyping,
  takeBackTyping,
  unsavedTyping,
  watchTyping,
  type TypingDeps,
  type TypingEdit,
} from './typing_rescue';

const doc = (text: string) => ({
  type: 'paragraph',
  content: text ? [{ type: 'text', text }] : [],
});

const stops: (() => void)[] = [];
afterEach(() => {
  for (const stop of stops.splice(0)) stop();
  localStorage.clear();
});

async function setup() {
  const { account, idb } = await offlineAccount(uuid7());
  const local = new WebLocalDB(account.userId, { indexedDB: idb, IDBKeyRange });
  const organize = new Organizer(account);
  const synced: string[] = [];
  const deps: TypingDeps = {
    account,
    local,
    organize,
    // Offline here: a sync brings nothing, but its turn is recorded.
    sync: { sync: async () => void synced.push('sync') },
  };
  const block = uuid7();
  await account.write('page_blocks', block, {
    collection_id: uuid7(),
    parent_id: null,
    kind: 'text',
    sort_key: 'a',
    block_props: { doc: doc('Alpha line'), style: 'bullet' },
  });
  const note = uuid7();
  await account.write('items', note, { type: 'note', title: 'Packing list' });
  await account.editNote(note, 'socks');
  return { account, local, deps, block, note, synced };
}

/** The page goes: a pagehide on `target`, with the editors registered as they are now. */
function pageGoes(target: EventTarget) {
  target.dispatchEvent(new Event('pagehide'));
}

const docText = (d: unknown) =>
  ((d as { content?: { text?: string }[] } | undefined)?.content ?? [])
    .map((n) => n.text ?? '')
    .join('');

describe('typing kept as the page goes', () => {
  it('comes back on the next load: a page line, a note and a title', async () => {
    const { account, local, deps, block, note, synced } = await setup();
    const target = new EventTarget();
    const first = keepTyping(deps, target);
    await first.ready;
    // Three editors with typing not stored yet.
    const off = [
      watchTyping(() => ({
        kind: 'text',
        block,
        doc: doc('Alpha line typed'),
        from: [doc('Alpha line')],
      })),
      watchTyping(() => ({ kind: 'note', item: note, md: 'socks\nchargers', from: ['socks'] })),
      watchTyping(() => ({
        kind: 'title',
        item: note,
        title: 'Packing list for Lisbon',
        from: ['Packing list'],
      })),
    ];
    pageGoes(target);
    // The page is gone: its editors and listeners with it.
    off.forEach((f) => f());
    first.stop();
    expect(localStorage.length).toBe(1);

    const outcomes = await takeBackTyping(deps);
    expect(outcomes).toEqual(['write', 'write', 'write']);
    expect(synced).toEqual(['sync']);
    const row = await account.store.row('page_blocks', block);
    expect(docText((row?.block_props as Record<string, unknown>).doc)).toBe('Alpha line typed');
    // The other props keys are left as they were.
    expect((row?.block_props as Record<string, unknown>).style).toBe('bullet');
    const item = await account.store.row('items', note);
    expect(item?.body_md).toBe('socks\nchargers');
    expect(item?.title).toBe('Packing list for Lisbon');
    // A normal save: the next version of the note, not a second one.
    expect(leaves(await account.revisions(note))).toHaveLength(1);
    // Forgotten once stored: a later load takes nothing back.
    expect(localStorage.length).toBe(0);
    expect(await local.drafts.count()).toBe(0);
    expect(await takeBackTyping(deps)).toEqual([]);
  });

  it('takes nothing when no editor has typing waiting', async () => {
    const { deps } = await setup();
    const target = new EventTarget();
    const keep = keepTyping(deps, target);
    stops.push(keep.stop);
    stops.push(watchTyping(() => null));
    pageGoes(target);
    expect(localStorage.length).toBe(0);
  });

  it('writes nothing when the save had landed after all', async () => {
    const { account, deps, block, note } = await setup();
    await account.editNote(note, 'socks\nchargers');
    const outbox = (await account.store.outbox({ paused: false })).length;
    const outcomes = await takeBackFrom(deps, [
      { kind: 'text', block, doc: doc('Alpha line'), from: [doc('Alpha')] },
      { kind: 'note', item: note, md: 'socks\nchargers', from: ['socks'] },
    ]);
    expect(outcomes).toEqual(['stored', 'stored']);
    expect((await account.store.outbox({ paused: false })).length).toBe(outbox);
  });

  it('writes the typing over an earlier save of the same editor that landed', async () => {
    const { account, deps, block } = await setup();
    // "Alpha line ty" landed; "Alpha line typed" was on its way when the page went.
    await account.write('page_blocks', block, { block_props: { doc: doc('Alpha line ty') } });
    const outcomes = await takeBackFrom(deps, [
      {
        kind: 'text',
        block,
        doc: doc('Alpha line typed'),
        from: [doc('Alpha line'), doc('Alpha line ty')],
      },
    ]);
    expect(outcomes).toEqual(['write']);
    const row = await account.store.row('page_blocks', block);
    expect(docText((row?.block_props as Record<string, unknown>).doc)).toBe('Alpha line typed');
  });

  it('never writes over a line or a title another device changed since', async () => {
    const { account, deps, block, note, synced } = await setup();
    // The other device's edit arrives with the sync, before the rows are read.
    deps.sync.sync = async () => {
      synced.push('sync');
      await account.write('page_blocks', block, { block_props: { doc: doc('From the Mac') } });
      await account.write('items', note, { title: 'Named on the Mac' });
    };
    const outcomes = await takeBackFrom(deps, [
      { kind: 'text', block, doc: doc('Alpha line typed'), from: [doc('Alpha line')] },
      { kind: 'title', item: note, title: 'Packing list for Lisbon', from: ['Packing list'] },
    ]);
    expect(outcomes).toEqual(['changed', 'changed']);
    const row = await account.store.row('page_blocks', block);
    expect(docText((row?.block_props as Record<string, unknown>).doc)).toBe('From the Mac');
    expect((await account.store.row('items', note))?.title).toBe('Named on the Mac');
  });

  it('keeps a note changed elsewhere as a second version beside the newer one', async () => {
    const { account, deps, note } = await setup();
    // The Mac's next version of "socks", pulled while the tab was gone.
    const [socks] = await account.revisions(note);
    await account.write('note_revisions', uuid7(), {
      item_id: note,
      parent_rev_id: socks!.id,
      resolves: [],
      device_id: uuid7(),
      body_md: 'socks (Mac)',
    });
    expect((await account.store.row('items', note))?.body_md).toBe('socks (Mac)');
    const outcomes = await takeBackFrom(deps, [
      { kind: 'note', item: note, md: 'socks\nchargers', from: ['socks'] },
    ]);
    expect(outcomes).toEqual(['conflict']);
    const revs = await account.revisions(note);
    const tips = leaves(revs).map((r) => r.body_md);
    expect(tips.sort()).toEqual(['socks (Mac)', 'socks\nchargers'].sort());
    // The second version grows from the text the typing started from.
    const mine = revs.find((r) => r.body_md === 'socks\nchargers')!;
    expect(revs.find((r) => r.id === mine.parent_rev_id)?.body_md).toBe('socks');
    expect((await account.store.row('items', note))?.conflict).toBe(true);
  });

  it('leaves a block or a note deleted since', async () => {
    const { account, deps, block, note } = await setup();
    await account.delete('page_blocks', block);
    await account.delete('items', note);
    const outcomes = await takeBackFrom(deps, [
      { kind: 'text', block, doc: doc('Alpha line typed'), from: [doc('Alpha line')] },
      { kind: 'note', item: note, md: 'socks\nchargers', from: ['socks'] },
    ]);
    expect(outcomes).toEqual(['gone', 'gone']);
    expect((await account.store.row('page_blocks', block))?.deleted_at).not.toBeNull();
  });

  it('is kept again if the page goes before what it took back is stored', async () => {
    const { deps, block } = await setup();
    const edit: TypingEdit = {
      kind: 'text',
      block,
      doc: doc('Alpha line typed'),
      from: [doc('Alpha line')],
    };
    const target = new EventTarget();
    const before = keepTyping(deps, target);
    await before.ready;
    stops.push(watchTyping(() => edit));
    pageGoes(target);
    before.stop();
    stops.splice(0).forEach((f) => f());
    // The next load is under way (its sync not back yet) when that page goes too.
    let release = () => undefined as void;
    deps.sync.sync = () => new Promise<void>((r) => (release = r));
    const next = keepTyping(deps, target);
    await waitUntil(() => unsavedTyping().length === 1);
    pageGoes(target);
    next.stop();
    release();
    await next.ready;
    // The load after that still has it.
    deps.sync.sync = async () => undefined;
    expect(await takeBackTyping(deps)).toEqual(['write']);
  });

  it('refuses what is not a rescue', () => {
    expect(readTyping('not json')).toEqual([]);
    expect(readTyping(JSON.stringify({ edits: 'no' }))).toEqual([]);
    const ok = { kind: 'note', item: uuid7(), md: 'a', from: ['b'] };
    expect(
      readTyping(
        JSON.stringify({
          edits: [
            ok,
            { kind: 'note', item: 3, md: 'a', from: [] },
            { kind: 'text', block: uuid7(), from: 'x' },
            { kind: 'title', item: uuid7(), title: 7, from: [] },
            { kind: 'other' },
          ],
        }),
      ),
    ).toEqual([ok]);
  });
});

/** Rescues `edits` as a page going would, then takes them back as the next load does. */
async function takeBackFrom(deps: Parameters<typeof keepTyping>[0], edits: TypingEdit[]) {
  const target = new EventTarget();
  const keep = keepTyping(deps, target);
  await keep.ready;
  const off = edits.map((e) => watchTyping(() => e));
  pageGoes(target);
  off.forEach((f) => f());
  keep.stop();
  return takeBackTyping(deps);
}

async function waitUntil(done: () => boolean) {
  for (let i = 0; i < 100 && !done(); i += 1) await new Promise((r) => setTimeout(r, 5));
  expect(done()).toBe(true);
}
