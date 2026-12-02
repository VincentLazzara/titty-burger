// vitest:popup_bookmark (WP-2.15): the popup's bookmark on the event page. One save per page,
// the remembered collection, a moved collection, tags, a note, Undo, and non-web pages.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { uuid7 } from '../sync/hlc';
import { SimDevice } from '../sync/testing/runner';
import { TestStack, type ScenarioUser } from '../sync/testing/stack';
import {
  NOT_A_BOOKMARK,
  bookmarkCollection,
  bookmarkNote,
  bookmarkPage,
  bookmarkTag,
  bookmarkUndo,
} from './bookmark';

const stack = new TestStack();
let user: ScenarioUser;
const TIMEOUT = 60_000;
const PAGE = 'https://shop.example.com/tables/walnut';
const save = (dev: SimDevice, url = PAGE) =>
  bookmarkPage(dev.install, { cmd: 'bookmarkPage', url, title: 'Walnut table' });

beforeAll(async () => {
  user = await stack.createUser('popup-bookmark');
});
afterAll(async () => {
  if (user) await stack.deleteUser(user.id).catch(() => undefined);
});

describe('popup bookmark', () => {
  it(
    'saves once into the remembered collection, takes a note and tags, and syncs',
    async () => {
      const dev = new SimDevice(stack, 'firefox-pb', 'firefox');
      const account = await dev.install.signInWithPassword(user.email, user.password);
      const apartment = uuid7();
      const other = uuid7();
      await account.write('collections', apartment, { name: 'Apartment', sort_key: 'm' });
      await account.write('collections', other, { name: 'Ideas', sort_key: 'n' });
      await account.write('user_settings', user.id, { default_collection_id: apartment });

      const first = await save(dev);
      expect(first).toMatchObject({ created: true, collectionId: apartment, note: '', tags: [] });
      expect(await account.store.row('items', first.itemId)).toMatchObject({
        type: 'bookmark',
        captured_by: 'extension',
        source_url: PAGE,
        source_title: 'Walnut table',
        source_domain: 'shop.example.com',
      });
      const outbox = (await account.store.outbox()).length;
      expect(await save(dev)).toMatchObject({ itemId: first.itemId, created: false });
      expect((await account.store.outbox()).length).toBe(outbox);

      await bookmarkNote(dev.install, first.itemId, 'check the legs');
      await bookmarkTag(dev.install, first.itemId, 'Furniture');
      const tagged = await bookmarkTag(dev.install, first.itemId, ' furniture ');
      expect(tagged.tags).toEqual(['Furniture']);
      const moved = await bookmarkCollection(dev.install, first.itemId, other);
      expect(moved).toMatchObject({ collectionId: other, note: 'check the legs' });
      expect((await bookmarkCollection(dev.install, first.itemId, null)).collectionId).toBeNull();

      await account.sync();
      const items = await stack.select('items', { user_id: `eq.${user.id}`, type: 'eq.bookmark' });
      expect(items).toHaveLength(1);
      expect(items[0]).toMatchObject({ source_url: PAGE, body_md: 'check the legs' });
      const live = (
        await stack.select('item_collections', { item_id: `eq.${first.itemId}` })
      ).filter((r) => r.deleted_at === null);
      expect(live).toEqual([]);
      dev.install.close();
    },
    TIMEOUT,
  );

  it('Undo deletes the bookmark; the next open saves a new one', async () => {
    const dev = new SimDevice(stack, 'firefox-pb2', 'firefox');
    dev.online = false;
    const first = await save(dev, `${PAGE}?undo`);
    await bookmarkUndo(dev.install, first.itemId);
    const store = (await dev.install.unassigned()).store;
    expect(await store.row('items', first.itemId)).toMatchObject({
      deleted_at: expect.any(String),
    });
    await expect(bookmarkNote(dev.install, first.itemId, 'x')).rejects.toThrow(NOT_A_BOOKMARK);
    const second = await save(dev, `${PAGE}?undo`);
    expect(second.created).toBe(true);
    expect(second.itemId).not.toBe(first.itemId);
    dev.install.close();
  });

  it('refuses pages that are not web pages and ids that are not bookmarks', async () => {
    const dev = new SimDevice(stack, 'firefox-pb3', 'firefox');
    dev.online = false;
    await expect(save(dev, 'about:newtab')).rejects.toThrow('not_web_page');
    await expect(bookmarkUndo(dev.install, uuid7())).rejects.toThrow(NOT_A_BOOKMARK);
    dev.install.close();
  });

  it('takes a note, tags and Undo on the listing item a lot page saves; refuses a note item', async () => {
    const dev = new SimDevice(stack, 'firefox-pb4', 'firefox');
    dev.online = false;
    const account = await dev.install.captureTarget();
    const lot = uuid7();
    await account.write('items', lot, { type: 'auction', source_url: 'https://hibid.com/lot/1/a' });
    expect(await bookmarkNote(dev.install, lot, 'pick up Saturday')).toMatchObject({
      itemId: lot,
      note: 'pick up Saturday',
    });
    expect((await bookmarkTag(dev.install, lot, 'Signs')).tags).toEqual(['Signs']);
    await bookmarkUndo(dev.install, lot);
    expect((await account.store.row('items', lot))?.deleted_at).toBeTruthy();
    const note = uuid7();
    await account.write('items', note, { type: 'note', body_md: 'x' });
    await expect(bookmarkUndo(dev.install, note)).rejects.toThrow(NOT_A_BOOKMARK);
    dev.install.close();
  });
});
