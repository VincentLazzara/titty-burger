// vitest:menu_saves (WP-2.14, CAP-02, LIB-02): destinations of a save (remembered, Inbox, a chosen
// collection, a collection deleted meanwhile), recent collections, the HUD's note, tag and
// collection requests and the toolbar badge where the HUD cannot run.
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { HudState } from '../acquire/capture';
import { uuid7 } from '../sync/hlc';
import { SimDevice } from '../sync/testing/runner';
import { TestStack, type ScenarioUser } from '../sync/testing/stack';
import type { Account } from '../sync/engine';
import {
  addToDestination,
  collectionChoices,
  collectionsOf,
  moveToCollection,
  recentCollections,
} from './destination';
import { Feedback, type FeedbackApi } from './feedback';
import type { Logger } from './log';
import { MenuSaves } from './menu_saves';

const stack = new TestStack();
let user: ScenarioUser;
let dev: SimDevice;
let account: Account;
const ids = { apartment: uuid7(), studio: uuid7(), garden: uuid7() };

beforeAll(async () => {
  user = await stack.createUser('menu-saves');
  dev = new SimDevice(stack, 'firefox-menus', 'firefox');
  account = await dev.install.signInWithPassword(user.email, user.password);
  await account.write('collections', ids.apartment, { name: 'Apartment', sort_key: 'm' });
  await account.write('collections', ids.studio, { name: 'Studio', sort_key: 'p' });
  await account.write('collections', ids.garden, { name: 'Garden', sort_key: 't' });
}, 60_000);

afterAll(async () => {
  dev?.install.close();
  if (user) await stack.deleteUser(user.id).catch(() => undefined);
});

async function item(type = 'bookmark'): Promise<string> {
  const id = uuid7();
  await account.write('items', id, { type, source_url: 'https://example.com/a' });
  return id;
}

const log: Logger = { log: () => undefined };

function saves(): MenuSaves {
  return new MenuSaves({
    install: async () => dev.install,
    log,
    sync: () => undefined,
    feedback: new Feedback({} as FeedbackApi),
    saveForReading: () => Promise.reject(new Error('not used')),
  });
}

describe('destinations', () => {
  it('uses the remembered collection, Inbox, a chosen one, and Inbox for a deleted one', async () => {
    const a = await item();
    await addToDestination(account, a);
    expect(await collectionsOf(account, a)).toEqual([]);

    await account.write('user_settings', user.id, { default_collection_id: ids.studio });
    const b = await item();
    await addToDestination(account, b);
    expect(await collectionsOf(account, b)).toEqual([{ id: ids.studio, name: 'Studio' }]);

    const c = await item();
    await addToDestination(account, c, null);
    expect(await collectionsOf(account, c)).toEqual([]);

    const d = await item();
    await addToDestination(account, d, ids.apartment);
    expect(await collectionsOf(account, d)).toEqual([{ id: ids.apartment, name: 'Apartment' }]);

    const gone = uuid7();
    await account.write('collections', gone, { name: 'Gone', sort_key: 'z' });
    await account.delete('collections', gone);
    const e = await item();
    await addToDestination(account, e, gone);
    expect(await collectionsOf(account, e)).toEqual([]);
    await account.write('user_settings', user.id, { default_collection_id: null });
  });

  it('moves an item to one collection and lists recent collections newest first', async () => {
    const a = await item();
    await addToDestination(account, a, ids.garden);
    await moveToCollection(account, a, ids.apartment);
    expect(await collectionsOf(account, a)).toEqual([{ id: ids.apartment, name: 'Apartment' }]);
    const recent = await recentCollections(account);
    expect(recent.map((c) => c.name)).toEqual(['Apartment', 'Garden', 'Studio']);
    expect((await recentCollections(account, ids.apartment)).map((c) => c.name)).toEqual([
      'Garden',
      'Studio',
    ]);
    await moveToCollection(account, a, null);
    expect(await collectionsOf(account, a)).toEqual([]);
    await expect(moveToCollection(account, a, uuid7())).rejects.toThrow('collection not found');
  });
});

describe('HUD requests', () => {
  it('adds and removes tags, saves a note, moves with "Use for new saves", lists choices', async () => {
    const menus = saves();
    const id = await item();
    let view = (await menus.handle({ cmd: 'hudTag', itemId: id, tag: 'lamp, Hallway ,lamp' })) as {
      tags: { tag: string }[];
    };
    expect(view.tags.map((t) => t.tag).sort()).toEqual(['Hallway', 'lamp']);
    view = (await menus.handle({ cmd: 'hudTag', itemId: id, tag: 'LAMP', remove: true })) as {
      tags: { tag: string }[];
    };
    expect(view.tags.map((t) => t.tag)).toEqual(['Hallway']);

    const noted = await menus.handle({ cmd: 'hudNote', itemId: id, body: 'Measure first' });
    expect(noted).toMatchObject({ note: 'Measure first', canNote: true, type: 'bookmark' });
    await expect(menus.handle({ cmd: 'hudNote', itemId: id, body: '  ' })).rejects.toThrow();

    const moved = await menus.handle({
      cmd: 'hudMove',
      itemId: id,
      collectionId: ids.garden,
      remember: true,
    });
    expect(moved).toMatchObject({ collection: { id: ids.garden, name: 'Garden' } });
    expect((await account.store.row('user_settings', user.id))?.default_collection_id).toBe(
      ids.garden,
    );
    const choices = await menus.handle({ cmd: 'hudCollections' });
    expect(choices).toMatchObject({ remembered: { id: ids.garden } });
    expect(
      (choices as Awaited<ReturnType<typeof collectionChoices>>).recent.map((c) => c.id),
    ).not.toContain(ids.garden);
    await expect(menus.handle({ cmd: 'hudTag', itemId: uuid7(), tag: 'x' })).rejects.toThrow(
      'unknown item',
    );

    // The server accepts every row the HUD wrote.
    await account.sync();
    expect(await account.store.outbox()).toEqual([]);
    const [server] = await stack.select('items', { id: `eq.${id}` });
    expect(server.body_md).toBe('Measure first');
  }, 60_000);

  it('a text item has no separate note', async () => {
    const id = await item('text');
    await account.editNote(id, 'The selected words');
    const view = await saves().describe(account, id);
    expect(view).toMatchObject({ type: 'text', canNote: false, note: null, listing: null });
  });
});

describe('feedback', () => {
  function api(hud: boolean) {
    const calls: unknown[] = [];
    const fake: FeedbackApi = {
      scripting: {
        executeScript: vi.fn(async () => {
          if (!hud) throw new Error('Missing host permission for the tab');
          return [];
        }),
      } as unknown as FeedbackApi['scripting'],
      action: {
        setBadgeText: vi.fn(async (d) => void calls.push(['text', d])),
        setBadgeBackgroundColor: vi.fn(async (d) => void calls.push(['color', d])),
        setTitle: vi.fn(async (d) => void calls.push(['title', d])),
      } as unknown as FeedbackApi['action'],
      i18n: {
        getMessage: (key: string, subs?: string | string[]) =>
          key === 'badgeSavedTo' ? `Saved to ${String([subs].flat()[0])}` : key,
      },
    };
    return { fake, calls };
  }
  const saved: HudState = {
    itemId: uuid7(),
    phase: 'saved',
    saved: {
      type: 'bookmark',
      collection: { id: ids.apartment, name: 'Apartment' },
      tags: [],
      note: null,
      canNote: true,
    },
  };

  it('shows the HUD where it can run, and the toolbar badge where it cannot', async () => {
    const ok = api(true);
    expect(await new Feedback(ok.fake).show(7, saved)).toBe(true);
    expect(ok.calls).toEqual([]);

    const blocked = api(false);
    expect(await new Feedback(blocked.fake).show(7, saved)).toBe(false);
    expect(blocked.calls).toEqual([
      ['text', { tabId: 7, text: '✓' }],
      ['color', { tabId: 7, color: '#34c759' }],
      ['title', { tabId: 7, title: 'Saved to Apartment' }],
    ]);
    const failed = api(false);
    await new Feedback(failed.fake).show(8, { itemId: uuid7(), phase: 'failed' });
    expect(failed.calls[0]).toEqual(['text', { tabId: 8, text: '!' }]);
    expect(failed.calls[2]).toEqual(['title', { tabId: 8, title: 'badgeFailed' }]);
  });
});
