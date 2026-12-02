// vitest:picker_save (WP-2.17, CAP-08): the event page side of the picker on a local account. Each
// image commits on its own; a failed one keeps its item and the image save's Pending notice (so
// ImageCapture Retry and screenshot work); the same bytes in one Save click make one item; the
// chosen collection is used; the screenshot shows the page's tab first.
import { createCanvas } from '@napi-rs/canvas';
import { describe, expect, test } from 'vitest';
import type { HudState } from '../acquire/capture';
import type { Executors, Fetched } from '../acquire/plan';
import { IMAGE_NOT_SAVED, pendingImage, prepareImage } from '../acquire/save';
import type { Logger } from '../background/log';
import { nodeCanvas } from '../blob/test-canvas';
import { uuid7 } from '../sync/hlc';
import { SimDevice } from '../sync/testing/runner';
import { TestStack } from '../sync/testing/stack';
import { PickerSaver, type PickerBrowser } from './save';
import type { PickerPage, PickerRequest } from './types';

const PAGE: PickerPage = {
  tabId: 7,
  windowId: 3,
  url: 'https://shop.example.com/gallery',
  title: 'Gallery',
};

async function png(width: number, color: string): Promise<Uint8Array> {
  const canvas = createCanvas(width, 100);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = color;
  ctx.fillRect(0, 0, width, 100);
  return new Uint8Array(await canvas.encode('png'));
}

const log: Logger = { log: () => {} } as unknown as Logger;

function setup(answers: Record<string, Fetched>) {
  const device = new SimDevice(new TestStack(), `picker-${uuid7()}`, 'firefox');
  const shown: number[] = [];
  const aliases: string[] = [];
  const fake: PickerBrowser = {
    alias: async (_page, token, itemId) => {
      aliases.push(`${token}>${itemId}`);
      return token !== 'gone';
    },
    hasAccess: async (url) => url.startsWith('https://granted.example.net/'),
    executors: (): Executors => {
      const answer = async (url: string) => answers[url] ?? { ok: false, error: 'http_403' };
      return {
        dataUrl: answer,
        pageFetch: answer,
        pageCanvas: async () => ({ ok: false, error: 'no_element' }),
        backgroundFetch: answer,
        serverFetch: answer,
      };
    },
    prepare: (bytes, mime) => prepareImage(bytes, mime, nodeCanvas),
    showTab: async (tabId) => void shown.push(tabId),
  };
  const shots: string[] = [];
  const saver = new PickerSaver({
    install: async () => device.install,
    images: {
      screenshot: async (itemId: string): Promise<HudState> => {
        shots.push(itemId);
        return { itemId, phase: 'saved', screenshot: true };
      },
    },
    log,
    sync: () => {},
    browser: fake,
  });
  const request = (token: string, url: string, batch = 'b1', collectionId: string | null = null) =>
    ({
      cmd: 'pickerSave',
      batch,
      page: PAGE,
      collectionId,
      image: { token, srcUrl: url, urls: [url] },
    }) satisfies PickerRequest;
  return { device, saver, request, shown, shots, aliases };
}

describe('PickerSaver', () => {
  test('saved, duplicate and failed images each get their own outcome', async () => {
    const same = await png(300, '#c83214');
    const other = await png(320, '#1450c8');
    const ok = (bytes: Uint8Array): Fetched => ({ ok: true, bytes, contentType: 'image/png' });
    const { device, saver, request, aliases } = setup({
      'https://shop.example.com/a.png': ok(same),
      'https://shop.example.com/a-copy.png': ok(same),
      'https://granted.example.net/b.png': ok(other),
    });
    const account = await device.install.captureTarget();
    const collection = uuid7();
    await account.write('collections', collection, { name: 'Hallway', sort_key: 'm' });

    const outcomes = await Promise.all([
      saver.handle(request('t1', 'https://shop.example.com/a.png', 'b1', collection)),
      saver.handle(request('t2', 'https://shop.example.com/a-copy.png', 'b1', collection)),
      saver.handle(request('t3', 'https://granted.example.net/b.png', 'b1', collection)),
      saver.handle(request('t4', 'https://cdn.example.net/blocked.png', 'b1', collection)),
    ]);
    const statuses = outcomes.map((o) => o.status);
    expect(statuses.slice(0, 2).sort()).toEqual(['duplicate', 'saved']);
    expect(statuses.slice(2)).toEqual(['saved', 'failed']);
    const first = outcomes.find((o) => o.status === 'saved')!;
    const dup = outcomes.find((o) => o.status === 'duplicate')!;
    expect(dup).toEqual({ status: 'duplicate', sameAs: 'itemId' in first ? first.itemId : '' });
    const failed = outcomes[3];
    expect(failed).toMatchObject({
      status: 'failed',
      deniedHost: 'cdn.example.net',
      canRetry: true,
      canScreenshot: true,
      screenshotFailed: false,
    });

    // Three items (one per saved file, one for the failure), all in the chosen collection.
    const items = (await account.store.rows('items')).filter((i) => !i.deleted_at);
    expect(items).toHaveLength(3);
    for (const item of items) {
      expect(item).toMatchObject({ type: 'image', source_url: PAGE.url, source_title: 'Gallery' });
      const adds = await account.store.rowsOfItem('item_collections', item.id);
      expect(adds.map((a) => a.collection_id)).toEqual([collection]);
    }
    const failedId = 'itemId' in failed ? failed.itemId : '';
    expect(await account.store.rowsOfItem('assets', failedId)).toEqual([]);
    expect(await account.attention()).toEqual([IMAGE_NOT_SAVED]);
    expect(await pendingImage(account, failedId)).toEqual({
      itemId: failedId,
      tabId: PAGE.tabId,
      windowId: PAGE.windowId,
      frameId: 0,
      pageUrl: PAGE.url,
      documentUrl: PAGE.url,
      pageTitle: 'Gallery',
      srcUrl: 'https://cdn.example.net/blocked.png',
      urls: ['https://cdn.example.net/blocked.png'],
      deniedHost: 'cdn.example.net',
    });
    // The element is keyed by the item id too (canvas copy, screenshot).
    expect(aliases).toContain(`t4>${failedId}`);
    const saved = outcomes.filter((o) => o.status === 'saved');
    for (const o of saved) {
      const files = await account.store.rowsOfItem('assets', 'itemId' in o ? o.itemId : '');
      expect(files.map((a) => a.role).sort()).toEqual(['original', 'thumbnail']);
    }
  });

  test('the same bytes in another Save click are a new item; Inbox needs no collection', async () => {
    const bytes = await png(300, '#0a8c3c');
    const answer: Fetched = { ok: true, bytes, contentType: 'image/png' };
    const { device, saver, request } = setup({ 'https://shop.example.com/x.png': answer });
    const a = await saver.handle(request('t1', 'https://shop.example.com/x.png', 'one'));
    const b = await saver.handle(request('t1', 'https://shop.example.com/x.png', 'two'));
    expect([a.status, b.status]).toEqual(['saved', 'saved']);
    const account = await device.install.captureTarget();
    expect(await account.store.rows('item_collections')).toEqual([]);
  });

  test('a scanned element that is gone: no screenshot offered', async () => {
    const { saver, request } = setup({});
    const outcome = await saver.handle(request('gone', 'https://shop.example.com/x.png'));
    expect(outcome).toMatchObject({ status: 'failed', deniedHost: null, canScreenshot: false });
  });

  test('the screenshot shows the page tab first, then runs the image save screenshot', async () => {
    const { saver, request, shown, shots } = setup({});
    const failed = await saver.handle(request('t9', 'https://cdn.example.net/x.png'));
    const itemId = 'itemId' in failed ? failed.itemId : '';
    const outcome = await saver.handle({ cmd: 'pickerScreenshot', itemId });
    expect(shown).toEqual([PAGE.tabId]);
    expect(shots).toEqual([itemId]);
    expect(outcome).toEqual({ status: 'saved', itemId, screenshot: true });
  });
});
