// @vitest-environment jsdom
// vitest:draft_rescue (AU-11, round 2): what was typed just before the page goes survives a
// reload or a closed tab. Firefox drops an IndexedDB write started on pagehide (the round 2 probe:
// a transaction made at once in the handler, gone after the reload), so the draft is also put in
// localStorage then, at once, and the next load takes it back into the drafts table, unless the
// table has a newer one (another tab typed after).
import 'fake-indexeddb/auto';
import { IDBKeyRange } from 'fake-indexeddb';
import { uuid7 } from '@saver/extension/sync/hlc';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Organizer } from '@/core/organize';
import { WebLocalDB } from '@/prefs/db';
import { offlineAccount } from '../test/account';
import { draftKey, forgetRescuedDrafts, QuickNoteDraft } from './drafts';

afterEach(() => localStorage.clear());

async function setup() {
  const { account, idb } = await offlineAccount(uuid7());
  const local = new WebLocalDB(account.userId, { indexedDB: idb, IDBKeyRange });
  const organize = new Organizer(account);
  const drafts = () => new QuickNoteDraft(local, organize, draftKey(null));
  return { account, local, drafts };
}

describe('a draft rescued as the page goes', () => {
  it('comes back after a reload, and goes into the drafts table', async () => {
    const { local, drafts } = await setup();
    const id = uuid7();
    await drafts().keep({ id, text: 'Tile workshop' });
    // The page goes: the rescue is written; the IndexedDB write the page starts is lost.
    drafts().rescue({ id, text: 'Tile workshop on Tuesday' });
    const back = await drafts().load();
    expect(back).toEqual({ id, text: 'Tile workshop on Tuesday' });
    expect((await local.drafts.get(draftKey(null)))?.text).toBe(`${id}\nTile workshop on Tuesday`);
    expect(localStorage.length).toBe(0);
  });

  it('comes back empty when the field was cleared just before', async () => {
    const { local, drafts } = await setup();
    const id = uuid7();
    await drafts().keep({ id, text: 'call the framer' });
    drafts().rescue({ id, text: '' });
    expect(await drafts().load()).toBeNull();
    expect(await local.drafts.get(draftKey(null))).toBeUndefined();
  });

  // The test above failed 3 runs in 8: a keep and the rescue after it in one millisecond had the
  // same time, and the older draft won the tie. Here the clock stands still, so it is a tie always.
  it('wins over the keep before it in the same millisecond', async () => {
    const { local, drafts } = await setup();
    const id = uuid7();
    const now = vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2026-12-01T09:00:00Z'));
    try {
      await drafts().keep({ id, text: 'call the framer' });
      drafts().rescue({ id, text: 'call the framer at nine' });
      expect(await drafts().load()).toEqual({ id, text: 'call the framer at nine' });
      drafts().rescue({ id, text: '' });
      expect(await drafts().load()).toBeNull();
      expect(await local.drafts.get(draftKey(null))).toBeUndefined();
    } finally {
      now.mockRestore();
    }
  });

  it('loses to a newer draft another tab kept after it', async () => {
    const { drafts } = await setup();
    const id = uuid7();
    drafts().rescue({ id, text: 'from the closed tab' });
    // Another tab types later: its keep is newer than the rescue, and clears it.
    await new Promise((r) => setTimeout(r, 5));
    await drafts().keep({ id, text: 'from the open tab' });
    expect(await drafts().load()).toEqual({ id, text: 'from the open tab' });
    expect(localStorage.length).toBe(0);
  });

  it('is gone after the note is saved, and when the account signs out', async () => {
    const { account, drafts } = await setup();
    const id = uuid7();
    drafts().rescue({ id, text: 'saved soon' });
    await drafts().save({ id, text: 'saved soon' }, null);
    expect(localStorage.length).toBe(0);
    drafts().rescue({ id: uuid7(), text: 'left as the tab closed' });
    localStorage.setItem('other', 'kept');
    forgetRescuedDrafts(account.userId);
    expect(Object.keys(localStorage)).toEqual(['other']);
  });

  // Review seam: the board (BoardStage, key board:<id>) and the page text (typing_rescue.ts) keep
  // their rescues here too, with JSON as the text. What they rely on: their key apart from the
  // notes', the text back whole, an empty text clearing it, and Sign Out forgetting it.
  it('keeps another key’s rescue apart, its text whole, and Sign Out forgets it', async () => {
    const { account, local, drafts } = await setup();
    const board = uuid7();
    const other = new QuickNoteDraft(local, new Organizer(account), `board:${board}`);
    const text = JSON.stringify({ elements: [{ text: 'line one\nline two' }] });
    await drafts().keep({ id: uuid7(), text: 'a note' });
    other.rescue({ id: board, text });
    expect(await other.load()).toEqual({ id: board, text });
    expect((await drafts().load())?.text).toBe('a note');
    await other.keep({ id: board, text: '' });
    expect(await other.load()).toBeNull();
    other.rescue({ id: board, text });
    forgetRescuedDrafts(account.userId);
    expect(localStorage.length).toBe(0);
  });
});
