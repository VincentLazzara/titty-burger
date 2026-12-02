// vitest:snip (WP-2.19): the region math, the snip fields and Save of a snip draft. The browser
// path (crosshair, captureVisibleTab, preview) is e2e:region_snip.
import { createCanvas } from '@napi-rs/canvas';
import { IDBFactory, IDBKeyRange } from 'fake-indexeddb';
import { describe, expect, test } from 'vitest';
import { nodeCanvas } from '../../blob/test-canvas';
import { Drafts, DraftsDB } from '../../panel/drafts';
import { ACCOUNT_CHANGED } from '../../panel/save';
import { uuid7 } from '../../sync/hlc';
import { SimDevice } from '../../sync/testing/runner';
import { TestStack } from '../../sync/testing/stack';
import { cleanFields, parseTags } from './fields';
import { captureScale, isClick, pixelSize, selection, toPage } from './geometry';
import { rememberedCollection, saveSnip, type SnipDraft } from './save';
import { pngSize } from './service';

describe('region math', () => {
  const view = { width: 800, height: 600 };

  test('a drag in any direction is one rectangle in whole CSS px, clamped to the viewport', () => {
    expect(selection({ x: 300, y: 250 }, { x: 100.4, y: 99.6 }, view)).toEqual({
      x: 100,
      y: 100,
      width: 200,
      height: 150,
    });
    expect(selection({ x: 700, y: 500 }, { x: 900, y: -40 }, view)).toEqual({
      x: 700,
      y: 0,
      width: 100,
      height: 500,
    });
  });

  test('a press without a real drag is a click', () => {
    expect(isClick(selection({ x: 10, y: 10 }, { x: 12, y: 40 }, view))).toBe(true);
    expect(isClick(selection({ x: 10, y: 10 }, { x: 14, y: 14 }, view))).toBe(false);
  });

  test('page coordinates add the scroll position', () => {
    expect(toPage({ x: 25, y: 100, width: 200, height: 150 }, { x: 75, y: 400.4 })).toEqual({
      x: 100,
      y: 500,
      width: 200,
      height: 150,
    });
  });

  test('the capture scale removes the tab zoom that Firefox applies again', () => {
    expect(captureScale(2, 1)).toBe(2);
    expect(captureScale(3, 1.5)).toBe(2);
    expect(captureScale(1.5, 0)).toBe(1.5);
    expect(pixelSize({ x: 0, y: 0, width: 150, height: 100 }, 3)).toEqual({
      width: 450,
      height: 300,
    });
  });
});

describe('snip fields', () => {
  test('tags are comma-separated, trimmed and unique by normalized form', () => {
    expect(parseTags(' Joinery, walnut ,, JOINERY,  Walnut  Leg ')).toEqual([
      'Joinery',
      'walnut',
      'Walnut  Leg',
    ]);
    expect(parseTags('')).toEqual([]);
  });

  test('fields from a message keep only values of the right type', () => {
    expect(
      cleanFields({
        caption: 7 as unknown as string,
        collectionId: '',
        tags: ['a', 3] as string[],
      }),
    ).toEqual({ caption: '', collectionId: '', tags: ['a'] });
    expect(cleanFields(undefined)).toEqual({ caption: '', collectionId: null, tags: [] });
  });
});

async function testPng(width: number, height: number): Promise<Uint8Array> {
  const canvas = createCanvas(width, height);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = 'rgb(200, 40, 40)';
  ctx.fillRect(0, 0, width / 2, height);
  ctx.fillStyle = 'rgb(40, 40, 200)';
  ctx.fillRect(width / 2, 0, width / 2, height);
  return new Uint8Array(await canvas.encode('png'));
}

function newDrafts(): Drafts {
  return new Drafts(new DraftsDB({ indexedDB: new IDBFactory(), IDBKeyRange }));
}

async function snipDraft(account: string, png: Uint8Array, url: string): Promise<SnipDraft> {
  return {
    id: uuid7(),
    kind: 'snip',
    account,
    url,
    title: 'Walnut side table',
    tabId: 3,
    body: '',
    assets: [],
    updatedAt: new Date().toISOString(),
    image: {
      png,
      width: 80,
      height: 60,
      devicePixelRatio: 2,
      region: { x: 10, y: 20, width: 40, height: 30 },
    },
    caption: '',
    collectionId: null,
    tags: [],
  };
}

describe('saveSnip', () => {
  test('one snip item with the screenshot, thumbnail, caption, tags and collection; the draft goes', async () => {
    const dev = new SimDevice(new TestStack(), 'firefox-snip', 'firefox');
    const account = await dev.install.captureTarget();
    const collection = uuid7();
    await account.write('collections', collection, { name: 'Workshop', sort_key: 'm' });
    await account.write('tag_rules', uuid7(), {
      match_kind: 'type',
      match_value: 'snip',
      tag: 'Snips',
      enabled: true,
    });
    const drafts = newDrafts();
    const png = await testPng(80, 60);
    const draft = await snipDraft(account.userId, png, 'https://shop.example.com/table?ref=2');
    await drafts.put(draft);

    const fields = {
      caption: 'Leg joint',
      collectionId: collection,
      tags: ['joinery', 'snips', 'walnut'],
    };
    const saved = await saveSnip(account, drafts, draft, fields, nodeCanvas);
    expect(saved).toEqual({ itemId: draft.id, created: true });
    expect(await drafts.get(draft.id)).toBeNull();

    const item = (await account.store.row('items', draft.id))!;
    expect(item).toMatchObject({
      type: 'snip',
      title: null,
      captured_by: 'extension',
      source_url: 'https://shop.example.com/table?ref=2',
      source_title: 'Walnut side table',
      source_domain: 'shop.example.com',
      body_md: 'Leg joint',
    });
    const assets = await account.store.rowsOfItem('assets', draft.id);
    const shot = assets.find((a) => a.role === 'screenshot')!;
    expect(shot).toMatchObject({
      acquisition: 'screenshot',
      mime: 'image/png',
      width: 80,
      height: 60,
      bytes: png.length,
      bucket: 'originals',
      source_image_url: null,
      state: 'pending_upload',
    });
    expect(assets.map((a) => a.role).sort()).toEqual(['screenshot', 'thumbnail']);
    expect(item.cover_asset_id).toBe(shot.id);
    expect(await account.store.getBytes(shot.id as string)).toEqual(png);
    // The rule tag "Snips" and the user tag "snips" are one tag.
    const tags = (await account.store.rowsOfItem('item_tags', draft.id)).map(
      (t) => `${t.source}:${t.tag}`,
    );
    expect(tags.sort()).toEqual(['rule:Snips', 'user:joinery', 'user:walnut']);
    const links = await account.store.rowsOfItem('item_collections', draft.id);
    expect(links.map((l) => l.collection_id)).toEqual([collection]);

    // A second Save of the same draft adds nothing.
    const outbox = (await account.store.outbox()).length;
    const again = await saveSnip(account, drafts, draft, fields, nodeCanvas);
    expect(again).toEqual({ itemId: draft.id, created: false });
    expect((await account.store.outbox()).length).toBe(outbox);
    dev.install.close();
  });

  test('no caption, no tags, Inbox and a page that is not a web page still save', async () => {
    const dev = new SimDevice(new TestStack(), 'firefox-snip-2', 'firefox');
    const account = await dev.install.captureTarget();
    const drafts = newDrafts();
    const draft = await snipDraft(account.userId, await testPng(80, 60), '');
    await drafts.put(draft);
    await saveSnip(
      account,
      drafts,
      draft,
      { caption: '  ', collectionId: null, tags: [] },
      nodeCanvas,
    );
    const item = (await account.store.row('items', draft.id))!;
    expect(item).toMatchObject({ type: 'snip', source_url: null, source_title: null });
    expect(item.body_md ?? null).toBeNull();
    expect(await account.revisions(draft.id)).toEqual([]);
    expect(await account.store.rowsOfItem('item_collections', draft.id)).toEqual([]);
    dev.install.close();
  });

  test('a draft of another account is refused and kept', async () => {
    const dev = new SimDevice(new TestStack(), 'firefox-snip-3', 'firefox');
    const account = await dev.install.captureTarget();
    const drafts = newDrafts();
    const draft = await snipDraft('another-user', await testPng(80, 60), 'https://a.example/');
    await drafts.put(draft);
    await expect(saveSnip(account, drafts, draft, cleanFields({}), nodeCanvas)).rejects.toThrow(
      ACCOUNT_CHANGED,
    );
    expect(await drafts.get(draft.id)).not.toBeNull();
    expect(await account.store.row('items', draft.id)).toBeNull();
    dev.install.close();
  });

  test('the remembered collection is the default only while it is live', async () => {
    const dev = new SimDevice(new TestStack(), 'firefox-snip-4', 'firefox');
    const account = await dev.install.captureTarget();
    expect(await rememberedCollection(account)).toBeNull();
    const collection = uuid7();
    await account.write('collections', collection, { name: 'Apartment', sort_key: 'm' });
    await account.write('user_settings', account.userId, { default_collection_id: collection });
    expect(await rememberedCollection(account)).toBe(collection);
    await account.delete('collections', collection);
    expect(await rememberedCollection(account)).toBeNull();
    dev.install.close();
  });
});

test('pngSize reads the IHDR size', async () => {
  expect(pngSize(await testPng(81, 33))).toEqual({ width: 81, height: 33 });
  expect(pngSize(new Uint8Array(10))).toBeNull();
});
