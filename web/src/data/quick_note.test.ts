// vitest:quick_note (WP-10.5): the draft is kept, comes back after a reload, saves as one note
// (twice is still one), and is cleared on save. It never reaches the account database as a draft.
// Round 2 (AU-8): the note gets its id when it is saved, so it sorts by that time until the server
// answers; a retry of a save that got as far as the note writes that same note.
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb';
import { describe, expect, it, vi } from 'vitest';
import { uuid7 } from '@saver/extension/sync/hlc';
import { Organizer } from '@/core/organize';
import { WebLocalDB } from '@/prefs/db';
import { offlineAccount } from '../test/account';
import { QuickNoteDraft } from './drafts';

describe('quick note', () => {
  it('keeps the draft, restores it, and saves it as one note', async () => {
    const { account, idb } = await offlineAccount(uuid7());
    const local = new WebLocalDB(account.userId, { indexedDB: idb, IDBKeyRange });
    const organize = new Organizer(account);
    const drafts = new QuickNoteDraft(local, organize);
    const draft = QuickNoteDraft.fresh();

    await drafts.keep({ ...draft, text: 'buy fil' });
    await drafts.keep({ ...draft, text: 'buy film\nand batteries' });
    expect(await account.store.outbox()).toEqual([]);

    const reloaded = new QuickNoteDraft(local, organize);
    expect(await reloaded.load()).toEqual({ id: draft.id, text: 'buy film\nand batteries' });

    const id = (await reloaded.save({ id: draft.id, text: 'buy film\nand batteries' }))!;
    const note = await account.store.row('items', id);
    expect(note).toMatchObject({
      type: 'note',
      body_md: 'buy film\nand batteries',
      captured_by: 'web',
    });
    expect(note?.title).toBeUndefined();
    expect(await reloaded.load()).toBeNull();

    // A second Save of the same draft (a double press) makes no second item.
    await organize.saveNoteDraft(id, 'buy film\nand batteries');
    expect((await account.store.rows('items')).length).toBe(1);
    expect((await account.store.rows('note_revisions')).length).toBe(1);
    account.close();
    local.close();
  });

  it('files the note in the remembered collection and runs its rules', async () => {
    const { account, idb } = await offlineAccount(uuid7());
    const organize = new Organizer(account);
    const home = await organize.createCollection('Home');
    await account.write('user_settings', account.userId, { default_collection_id: home });
    await account.write('tag_rules', uuid7(), {
      match_kind: 'collection',
      match_value: home,
      tag: 'home',
      enabled: true,
    });
    await account.write('tag_rules', uuid7(), {
      match_kind: 'type',
      match_value: 'note',
      tag: 'notes',
      enabled: true,
    });
    const drafts = new QuickNoteDraft(
      new WebLocalDB(account.userId, { indexedDB: idb, IDBKeyRange }),
      organize,
    );
    const id = (await drafts.save({ id: uuid7(), text: 'hello' }))!;
    const tags = (await account.store.rowsOfItem('item_tags', id)).map((r) => r.tag).sort();
    expect(tags).toEqual(['home', 'notes']);
    expect(
      (await account.store.rowsOfItem('item_collections', id)).map((r) => r.collection_id),
    ).toEqual([home]);
    account.close();
  });

  it('a retry of a save that wrote the note writes that note again, not a second one', async () => {
    const { account, idb } = await offlineAccount(uuid7());
    const local = new WebLocalDB(account.userId, { indexedDB: idb, IDBKeyRange });
    const drafts = new QuickNoteDraft(local, new Organizer(account));
    const draft = { id: uuid7(), text: 'tiles' };
    // The note is written, then clearing the draft fails: the draft is left under the note's id.
    const failing = vi.spyOn(local.drafts, 'delete').mockRejectedValueOnce(new Error('quota'));
    const id = (await drafts.save(draft))!;
    failing.mockRestore();
    expect(id).not.toBe(draft.id);
    const left = await drafts.load();
    expect(left).toEqual({ id, text: 'tiles' });
    expect(await drafts.save({ ...left!, text: 'tiles, blue' })).toBe(id);
    const notes = await account.store.rows('items');
    expect(notes.map((n) => [n.id, n.body_md])).toEqual([[id, 'tiles, blue']]);
    account.close();
    local.close();
  });

  it('an empty draft is not kept and saves nothing', async () => {
    const { account } = await offlineAccount(uuid7());
    const drafts = new QuickNoteDraft(
      new WebLocalDB(account.userId, { indexedDB: new IDBFactory(), IDBKeyRange }),
      new Organizer(account),
    );
    await drafts.keep({ id: uuid7(), text: '   ' });
    expect(await drafts.load()).toBeNull();
    expect(await drafts.save({ id: uuid7(), text: ' ' })).toBeNull();
    expect(await account.store.rows('items')).toEqual([]);
    account.close();
  });
});
