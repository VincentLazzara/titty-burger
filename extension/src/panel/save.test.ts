// vitest:quick_note_save (WP-2.18): the event page's Save for the quick-note sidebar. The draft
// becomes one note item with the page as source, its first revision, rule tags and the default
// collection; the draft goes; a repeated Save makes no second item; the server gets the note.
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { UNASSIGNED } from '../sync/db';
import { uuid7 } from '../sync/hlc';
import { SimDevice } from '../sync/testing/runner';
import { TestStack, type ScenarioUser } from '../sync/testing/stack';
import { Drafts, DraftsDB, type Draft } from './drafts';
import { ACCOUNT_CHANGED, saveNote, type SaveNoteRequest } from './save';

const stack = new TestStack();
let user: ScenarioUser;
const TIMEOUT = 60_000;
const PAGE = 'https://shop.example.com/tables/walnut?ref=1';

beforeAll(async () => {
  user = await stack.createUser('quick-note');
});

afterAll(async () => {
  if (user) await stack.deleteUser(user.id).catch(() => undefined);
});

function newDrafts(): Drafts {
  return new Drafts(new DraftsDB({ indexedDB: new IDBFactory(), IDBKeyRange }));
}

async function keepDraft(
  drafts: Drafts,
  account: string,
  body: string,
  url = PAGE,
): Promise<Draft> {
  const draft: Draft = {
    id: uuid7(),
    kind: 'note',
    account,
    url,
    title: 'Walnut side table',
    tabId: 7,
    body,
    assets: [],
    updatedAt: new Date().toISOString(),
  };
  await drafts.put(draft);
  return draft;
}

const request = (d: Draft, body = d.body): SaveNoteRequest => ({
  cmd: 'saveNote',
  draftId: d.id,
  account: d.account,
  body,
  url: d.url || null,
  title: d.title,
});

describe('quick note Save', () => {
  it(
    'turns the draft into one note with the page as source, rule tags and the default collection',
    async () => {
      const dev = new SimDevice(stack, 'firefox-qn', 'firefox');
      const account = await dev.install.signInWithPassword(user.email, user.password);
      const collection = uuid7();
      const rule = uuid7();
      await account.write('collections', collection, { name: 'Apartment', sort_key: 'm' });
      await account.write('user_settings', user.id, { default_collection_id: collection });
      await account.write('tag_rules', rule, {
        match_kind: 'type',
        match_value: 'note',
        tag: 'Quick',
        enabled: true,
      });
      const drafts = newDrafts();
      const body = '# Walnut table\n\n- check the legs\n- [shop](https://shop.example.com)';
      const draft = await keepDraft(drafts, user.id, body);

      const saved = await saveNote(dev.install, request(draft), drafts);
      expect(saved).toEqual({ itemId: draft.id, created: true });
      expect(await drafts.get(draft.id)).toBeNull();
      expect(await account.store.row('items', draft.id)).toMatchObject({
        type: 'note',
        captured_by: 'extension',
        source_url: PAGE,
        source_title: 'Walnut side table',
        source_domain: 'shop.example.com',
        body_md: body,
      });

      // Saving the same draft again (the draft was not deleted after a crash) adds nothing.
      await drafts.put(draft);
      const outbox = (await account.store.outbox()).length;
      expect(await saveNote(dev.install, request(draft), drafts)).toEqual({
        itemId: draft.id,
        created: false,
      });
      expect((await account.store.outbox()).length).toBe(outbox);
      expect(await drafts.get(draft.id)).toBeNull();

      await account.sync();
      expect(await account.store.outbox()).toEqual([]);
      const items = await stack.select('items', { user_id: `eq.${user.id}`, type: 'eq.note' });
      expect(items).toHaveLength(1);
      expect(items[0]).toMatchObject({
        id: draft.id,
        source_url: PAGE,
        source_title: 'Walnut side table',
        source_domain: 'shop.example.com',
        captured_by: 'extension',
        body_md: body,
        conflict: false,
      });
      const revisions = await stack.select('note_revisions', { item_id: `eq.${draft.id}` });
      expect(revisions).toHaveLength(1);
      expect(revisions[0]).toMatchObject({ body_md: body, device_id: account.deviceId });
      const tags = await stack.select('item_tags', { item_id: `eq.${draft.id}` });
      expect(tags).toMatchObject([{ tag: 'Quick', source: 'rule', rule_id: rule }]);
      const memberships = await stack.select('item_collections', { item_id: `eq.${draft.id}` });
      expect(memberships).toMatchObject([{ collection_id: collection, deleted_at: null }]);
      dev.install.close();
    },
    TIMEOUT,
  );

  it('a changed body on a repeated Save becomes a new revision of the same item', async () => {
    const dev = new SimDevice(stack, 'firefox-qn2', 'firefox');
    dev.online = false;
    const drafts = newDrafts();
    const draft = await keepDraft(drafts, UNASSIGNED, 'first');
    await saveNote(dev.install, request(draft), drafts);
    await saveNote(dev.install, request(draft, 'first, then more'), drafts);
    const store = (await dev.install.unassigned()).store;
    expect((await store.rows('items')).map((r) => r.id)).toEqual([draft.id]);
    expect(await store.row('items', draft.id)).toMatchObject({ body_md: 'first, then more' });
    dev.install.close();
  });

  it('signed out, the note goes to the unassigned store; a non-web page is no source', async () => {
    const dev = new SimDevice(stack, 'firefox-qn3', 'firefox');
    dev.online = false;
    const drafts = newDrafts();
    const draft = await keepDraft(drafts, UNASSIGNED, 'a thought', 'about:newtab');
    await saveNote(dev.install, request(draft), drafts);
    const item = await (await dev.install.unassigned()).store.row('items', draft.id);
    expect(item).toMatchObject({ type: 'note', body_md: 'a thought' });
    expect(item).not.toHaveProperty('source_url');
    expect(await dev.install.unassignedItems()).toEqual([draft.id]);
    dev.install.close();
  });

  it(
    'refuses a draft of another account, an empty note and a bad id, and writes nothing',
    async () => {
      const dev = new SimDevice(stack, 'firefox-qn4', 'firefox');
      const account = await dev.install.signInWithPassword(user.email, user.password);
      const drafts = newDrafts();
      const other = await keepDraft(drafts, UNASSIGNED, 'started while signed out');
      await expect(saveNote(dev.install, request(other), drafts)).rejects.toThrow(ACCOUNT_CHANGED);
      const empty = await keepDraft(drafts, user.id, '  \n');
      await expect(saveNote(dev.install, request(empty), drafts)).rejects.toThrow('empty note');
      await expect(
        saveNote(dev.install, { ...request(empty, 'x'), draftId: 'not-a-uuid' }, drafts),
      ).rejects.toThrow('invalid draft id');
      expect(await account.store.row('items', other.id)).toBeNull();
      expect(await drafts.get(other.id)).not.toBeNull();
      dev.install.close();
    },
    TIMEOUT,
  );
});
