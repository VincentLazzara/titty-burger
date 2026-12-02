// e2e:acquire_routes (WP-1.1, CAP-01, CAP-02, CAP-04; fixtures in docs/dev-plan/06): "Add to
// image board" from Firefox's real image menu, for each acquisition fixture. The stored sha256
// (local commit, then the uploaded object) equals the bytes the fixture server sent; the HUD never
// shows "Saved" when the file was not saved. The two restart fixtures are in offline_save.spec.ts.
// Host names come from network.dns.localDomains (fixtures/acquire_server.ts); the permission
// prompt is answered with its real Allow or Deny button.
import { createCanvas, loadImage } from '@napi-rs/canvas';
import type { Page } from 'puppeteer-core';
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'vitest';
import { sha256Hex } from '../src/blob/sha256';
import { TestStack, type ScenarioUser } from '../src/sync/testing/stack';
import {
  addToImageBoard,
  answerPrompt,
  clickHud,
  extensionLog,
  hudCards,
  hudPhases,
  poll,
  recordHudPhases,
  serverItems,
  settledHud,
  signIn,
} from './acquire_helpers';
import {
  ACQUIRE_PREFS,
  SOLID,
  imageSha,
  startAcquireServer,
  type AcquireServer,
} from './fixtures/acquire_server';
import { startHarness, type Harness } from './harness';

const stack = new TestStack();
let user: ScenarioUser;
let harness: Harness;
let server: AcquireServer;

type Row = Record<string, unknown>;

beforeAll(async () => {
  user = await stack.createUser('acquire');
  server = await startAcquireServer();
  harness = await startHarness({ prefs: ACQUIRE_PREFS });
  const options = await signIn(harness, user.email, user.password);
  await options.close();
});

afterEach(async ({ task }) => {
  if (task.result?.state === 'fail' && harness) {
    console.log(await extensionLog(harness));
    console.log(JSON.stringify(server.log.slice(-6), null, 1));
  }
});

afterAll(async () => {
  await harness?.close();
  await server?.close();
  if (user) await stack.deleteUser(user.id).catch(() => undefined);
});

const pageUrl = (name: string) => server.url('page.test', `/page/${name}.html`);

async function open(name: string): Promise<Page> {
  const page = await harness.browser.newPage();
  await page.goto(pageUrl(name));
  await recordHudPhases(page);
  return page;
}

/** The item of a fixture page after its upload finished, with its assets. */
async function uploaded(name: string, roles = ['original', 'thumbnail']) {
  const { items, assets } = await poll(
    () => serverItems(stack, user.id, pageUrl(name)),
    (r) =>
      r.items.length === 1 &&
      roles.every((role) => r.assets.some((a) => a.role === role && a.state === 'uploaded')),
  );
  const file = assets.find((a) => a.role === roles[0])!;
  const bytes = await stack.serviceDownload(file.bucket as string, file.storage_path as string);
  return { item: items[0], assets, file, bytes };
}

async function expectSaved(page: Page) {
  const card = await settledHud(page);
  expect(card).toMatchObject({ phase: 'saved', title: 'Saved', screenshot: false });
  expect((await hudPhases(page))[card.item]).toEqual(['saving', 'saved']);
  return card;
}

/** The exact bytes the fixture server sent for `image`, stored and uploaded. */
async function expectExactBytes(name: string, image: string, acquisition: string) {
  const { item, assets, file, bytes } = await uploaded(name);
  expect(item).toMatchObject({
    type: 'image',
    captured_by: 'extension',
    source_url: pageUrl(name),
    source_domain: 'page.test',
    cover_asset_id: file.id,
  });
  expect(file).toMatchObject({
    role: 'original',
    acquisition,
    sha256: imageSha(image),
    mime: 'image/png',
    bucket: 'originals',
  });
  expect(await sha256Hex(bytes)).toBe(imageSha(image));
  const thumb = assets.find((a) => a.role === 'thumbnail')!;
  expect(thumb).toMatchObject({ bucket: 'derived', acquisition: 'page_local_reencoded' });
  return { item, file, thumb };
}

describe('acquisition routes', () => {
  test('cross-origin image without CORS headers: route 2 after Allow', async () => {
    const page = await open('cross');
    await addToImageBoard(harness, page);
    // While the prompt is open the HUD names the hosts: the image's, and the page's (Referer).
    const asking = await poll(
      () => hudCards(page),
      (cards) => cards.at(-1)?.detail.includes('cdn.test') ?? false,
    );
    expect(asking.at(-1)).toMatchObject({ phase: 'saving' });
    expect(asking.at(-1)?.detail).toContain('page.test');
    const prompt = await answerPrompt(harness.browser, true);
    expect(prompt.shown).toBe(true);
    expect(prompt.domains?.sort()).toEqual(['cdn.test', 'page.test']);
    const card = await expectSaved(page);
    const { item, file } = await expectExactBytes('cross', 'cross', 'background_fetch');
    expect(item.id).toBe(card.item);
    expect(file.source_image_url).toBe(server.url('cdn.test', '/img/cross.png'));
    expect(file).toMatchObject({ width: 320, height: 200 });
    // The HTTP image was fetched over HTTP: the extension CSP does not upgrade it.
    expect(server.log.some((e) => e.path === '/img/cross.png' && e.status === 200)).toBe(true);
    await page.close();
  });

  test('hotlink-protected image: route 2 sends the page as Referer', async () => {
    const page = await open('hotlink');
    await addToImageBoard(harness, page);
    // cdn.test was granted in the test before: no prompt (S2 C5).
    await expectSaved(page);
    await expectExactBytes('hotlink', 'hotlink', 'background_fetch');
    const fetches = server.log.filter((e) => e.path === '/img/hotlink.png');
    expect(fetches.at(-1)).toMatchObject({ status: 200, referer: server.url('page.test', '/') });
    await page.close();
  });

  test('blob: image: route 1 in the page, exact bytes', async () => {
    const page = await open('blob');
    await addToImageBoard(harness, page);
    await expectSaved(page);
    const { file } = await expectExactBytes('blob', 'blob', 'page_local');
    expect(String(file.source_image_url)).toMatch(/^blob:http:\/\/page\.test:\d+\//);
    await page.close();
  });

  test('revoked blob: image: a canvas copy labeled page_local_reencoded', async () => {
    const page = await open('revoked');
    await page.waitForFunction(() => document.body.dataset.revoked === '1');
    await addToImageBoard(harness, page);
    await expectSaved(page);
    const { file, bytes } = await uploaded('revoked');
    expect(file).toMatchObject({ acquisition: 'page_local_reencoded', width: 320, height: 200 });
    expect(await sha256Hex(bytes)).not.toBe(imageSha('revoked'));
    await page.close();
  });

  test('signed URL that expires 30 s after page load: bytes acquired at the click', async () => {
    const page = await open('signed');
    await addToImageBoard(harness, page);
    await expectSaved(page);
    await expectExactBytes('signed', 'signed', 'background_fetch');
    await page.close();
  });

  test('cookie-gated image on the same site: route 2 with the first-party cookie', async () => {
    const page = await open('cookie');
    await addToImageBoard(harness, page);
    expect((await answerPrompt(harness.browser, true)).shown).toBe(true);
    await expectSaved(page);
    await expectExactBytes('cookie', 'cookie', 'background_fetch');
    const last = server.log.filter((e) => e.path === '/img/cookie.png').at(-1);
    expect(last).toMatchObject({ host: 'img.page.test', status: 200 });
    expect(last?.cookie).toContain('gate=1');
    await page.close();
  });

  test('lazy image with srcset: the largest candidate is stored', async () => {
    const page = await open('lazy');
    await addToImageBoard(harness, page);
    await expectSaved(page);
    const { file } = await expectExactBytes('lazy', 'w1600', 'page_local');
    expect(file).toMatchObject({
      width: 1600,
      height: 1000,
      source_image_url: server.url('page.test', '/img/w1600.png'),
    });
    await page.close();
  });

  test('transparent image: the thumbnail is WebP from OffscreenCanvas in the event page', async () => {
    const page = await open('alpha');
    await addToImageBoard(harness, page);
    await expectSaved(page);
    const { thumb } = await expectExactBytes('alpha', 'alpha', 'page_local');
    expect(thumb).toMatchObject({ mime: 'image/webp', width: 300, height: 200 });
    const bytes = await stack.serviceDownload('derived', thumb.storage_path as string);
    expect(new TextDecoder().decode(bytes.subarray(8, 12))).toBe('WEBP');
    await page.close();
  });

  // The page's CSP (connect-src 'self') blocks route 1, so route 2 without credentials runs.
  test('CORS-enabled image, permission denied: route 2 without credentials', async () => {
    const page = await open('cors');
    await addToImageBoard(harness, page);
    expect((await answerPrompt(harness.browser, false)).shown).toBe(true);
    await expectSaved(page);
    await expectExactBytes('cors', 'cors', 'background_fetch');
    await page.close();
  });
});

/** Center pixel of a PNG and its size. */
async function inspectPng(bytes: Uint8Array) {
  const image = await loadImage(Buffer.from(bytes));
  const canvas = createCanvas(image.width, image.height);
  const ctx = canvas.getContext('2d');
  ctx.drawImage(image, 0, 0);
  const [r, g, b] = ctx.getImageData(image.width >> 1, image.height >> 1, 1, 1).data;
  return { width: image.width, height: image.height, center: [r, g, b] };
}

async function expectScreenshot(name: string, color: [number, number, number]) {
  const { item, file, bytes } = await uploaded(name, ['screenshot', 'thumbnail']);
  expect(file).toMatchObject({
    role: 'screenshot',
    acquisition: 'screenshot',
    source_image_url: null,
    mime: 'image/png',
    bucket: 'originals',
  });
  expect(item.cover_asset_id).toBe(file.id);
  const png = await inspectPng(bytes);
  // devicePixelRatio is 1 in this Firefox: the image's 320×200 CSS px.
  expect(png).toMatchObject({ width: 320, height: 200 });
  png.center.forEach((v, i) => expect(Math.abs(v - color[i])).toBeLessThanOrEqual(2));
}

describe('fall-through and the screenshot alternative', () => {
  test('host permission denied: no "Saved"; Retry fails again; the screenshot is offered and saved', async () => {
    const page = await open('denied');
    await addToImageBoard(harness, page);
    const prompt = await answerPrompt(harness.browser, false);
    expect(prompt.shown).toBe(true);
    expect([...(prompt.msgs ?? []), ...(prompt.domains ?? [])].join(' ')).toContain('deny.test');
    const card = await settledHud(page);
    expect(card).toMatchObject({
      phase: 'failed',
      title: "Couldn't save the image file",
      actions: ['close', 'retry', 'screenshot'],
    });
    expect(card.detail).toContain('deny.test');

    // The item exists with its page and no file; nothing claims the file was saved.
    const before = await poll(
      () => serverItems(stack, user.id, pageUrl('denied')),
      (r) => r.items.length === 1,
    );
    expect(before.items[0]).toMatchObject({ type: 'image', source_url: pageUrl('denied') });
    expect(before.assets).toEqual([]);
    // The page's own load, route 1 (page fetch, blocked by CORS) and route 2 without credentials
    // (blocked by CORS). Route 3 skips test hosts.
    expect(
      server.log.filter((e) => e.host === 'deny.test' && e.path === '/img/denied.png'),
    ).toHaveLength(3);

    await clickHud(page, 'retry');
    const again = await settledHud(page);
    expect(again).toMatchObject({ phase: 'failed', item: card.item });

    await clickHud(page, 'screenshot');
    await poll(
      async () => (await settledHud(page)).phase,
      (phase) => phase === 'saved',
    );
    const saved = await settledHud(page);
    expect(saved).toMatchObject({
      item: card.item,
      screenshot: true,
      title: 'Saved as a screenshot',
    });
    // "Saved" appeared only after the screenshot was stored.
    expect((await hudPhases(page))[card.item]).toEqual([
      'saving',
      'failed',
      'saving',
      'failed',
      'saved',
    ]);
    await expectScreenshot('denied', SOLID.denied);
    await page.close();
  });

  test('image gated by a partitioned cookie: route 2 gets 403, the screenshot is offered', async () => {
    const page = await open('partitioned');
    await addToImageBoard(harness, page);
    // cdn.test is granted already, so route 2 runs and gets 403 without the partitioned cookie.
    const card = await settledHud(page);
    expect(card).toMatchObject({ phase: 'failed', actions: ['close', 'retry', 'screenshot'] });
    const fetches = server.log.filter((e) => e.path === '/img/partitioned.png');
    expect(fetches.some((e) => e.status === 200 && e.cookie?.includes('pgate=1'))).toBe(true);
    expect(fetches.at(-1)).toMatchObject({ status: 403 });
    await clickHud(page, 'screenshot');
    await poll(
      async () => (await settledHud(page)).phase,
      (phase) => phase === 'saved',
    );
    await expectScreenshot('partitioned', SOLID.partitioned);
    await page.close();
  });

  test('the element shows another image by then: no screenshot, no "Saved"', async () => {
    const page = await open('swap');
    await addToImageBoard(harness, page);
    expect((await answerPrompt(harness.browser, false)).shown).toBe(true);
    const card = await settledHud(page);
    expect(card).toMatchObject({ phase: 'failed', actions: ['close', 'retry', 'screenshot'] });
    // A gallery puts another image into the clicked element.
    await page.evaluate(
      () =>
        new Promise<void>((resolve, reject) => {
          const img = document.getElementById('target') as HTMLImageElement;
          img.onload = () => resolve();
          img.onerror = () => reject(new Error('swapb did not load'));
          img.src = '/img/swapb.png';
        }),
    );
    await clickHud(page, 'screenshot');
    const after = await poll(
      async () => (await hudCards(page)).find((c) => c.item === card.item)!,
      (c) => c.phase === 'saved' || !c.actions.includes('screenshot'),
    );
    expect(after).toMatchObject({ phase: 'failed', actions: ['close', 'retry'] });
    expect(after.detail).toContain('The screenshot was not taken');
    expect((await hudPhases(page))[card.item]).toEqual(['saving', 'failed']);
    const stored = await poll(
      () => serverItems(stack, user.id, pageUrl('swap')),
      (r) => r.items.length === 1,
    );
    expect(stored.assets).toEqual([]);
    await page.close();
  });

  test('Add note in the HUD becomes the item note', async () => {
    const page = await harness.browser.newPage();
    await page.goto(pageUrl('cross'));
    await addToImageBoard(harness, page);
    const card = await settledHud(page);
    expect(card.phase).toBe('saved');
    await clickHud(page, 'add-note');
    await page.keyboard.type('For the hallway');
    await clickHud(page, 'save-note');
    const items = await poll(
      () => stack.select('items', { id: `eq.${card.item}` }) as Promise<Row[]>,
      (rows) => rows[0]?.body_md === 'For the hallway',
    );
    expect(items[0]).toMatchObject({ type: 'image' });
    await page.close();
  });
});
