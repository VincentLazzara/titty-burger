// e2e:multi_image (WP-2.17, CAP-08, TEST-14): "Choose images on this page…" from Firefox's real
// page menu opens the picker in a popup window. On a gallery page with 40 images, selecting 3
// saves exactly 3 items; one blocked image shows its own failure while the others save, and its
// Retry and "Save a screenshot instead" work from the picker. The Save click asks Firefox for the
// selected images' hosts (a trusted key press on the focused button; picker_helpers.ts) and the
// real prompt is answered. Same bytes under two URLs are saved once; the chosen collection is used.
import { createCanvas, loadImage } from '@napi-rs/canvas';
import type { Page } from 'puppeteer-core';
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'vitest';
import { sha256Hex } from '../src/blob/sha256';
import { uuid7 } from '../src/sync/hlc';
import { SimDevice } from '../src/sync/testing/runner';
import { TestStack, type ScenarioUser } from '../src/sync/testing/stack';
import { extensionLog, poll, serverItems, signIn } from './acquire_helpers';
import { ACQUIRE_PREFS } from './fixtures/acquire_server';
import {
  DENY_COLOR,
  gallerySha,
  startGalleryServer,
  type GalleryServer,
} from './fixtures/gallery_server';
import { startHarness, waitFor, type Harness } from './harness';
import {
  answerPickerPrompt,
  openPicker,
  pressEnter,
  recordTileStates,
  selectTiles,
  settledTiles,
  tileSelector,
  tileStates,
  tiles,
} from './picker_helpers';

const stack = new TestStack();
let user: ScenarioUser;
let harness: Harness;
let server: GalleryServer;
let gallery: Page;

type Row = Record<string, unknown>;

beforeAll(async () => {
  user = await stack.createUser('picker');
  server = await startGalleryServer();
  harness = await startHarness({ prefs: ACQUIRE_PREFS });
  const options = await signIn(harness, user.email, user.password);
  await options.close();
  gallery = await harness.browser.newPage();
  await gallery.goto(server.pageUrl);
  await gallery.waitForFunction(() =>
    [...document.images].every((img) => img.complete && img.naturalWidth > 0),
  );
});

afterEach(async ({ task }) => {
  if (task.result?.state === 'fail' && harness) console.log(await extensionLog(harness));
});

afterAll(async () => {
  await harness?.close();
  await server?.close();
  if (user) await stack.deleteUser(user.id).catch(() => undefined);
});

const name = (src: string) => /\/img\/([a-z0-9]+)\.png$/.exec(src)?.[1] ?? src;

/** The gallery's items on the server, with their assets, once `done` holds. */
function galleryItems(done: (r: { items: Row[]; assets: Row[] }) => boolean) {
  return poll(() => serverItems(stack, user.id, server.pageUrl), done, 45_000);
}

const uploaded = (assets: Row[], itemId: string, role: string) =>
  assets.find((a) => a.item_id === itemId && a.role === role && a.state === 'uploaded');

async function centerPixel(bytes: Uint8Array) {
  const image = await loadImage(Buffer.from(bytes));
  const canvas = createCanvas(image.width, image.height);
  const ctx = canvas.getContext('2d');
  ctx.drawImage(image, 0, 0);
  const [r, g, b] = ctx.getImageData(image.width >> 1, image.height >> 1, 1, 1).data;
  return { width: image.width, height: image.height, center: [r, g, b] };
}

describe('multi-image picker', () => {
  test('40 images: candidates are deduped and filtered; 3 selected save exactly 3, the blocked one shows its own failure', async () => {
    const picker = await openPicker(harness, gallery);
    const all = await tiles(picker);
    const names = all.map((t) => name(t.src));
    // 40 <img> with g01 twice, two icons and a tracking pixel, plus the CSS background and og:image.
    expect(all).toHaveLength(38);
    expect(new Set(names).size).toBe(38);
    for (const gone of ['tiny1', 'tiny2', 'pixel']) expect(names).not.toContain(gone);
    for (const kept of ['g01', 'g29', 'cdn', 'cors', 'deny', 'samea', 'sameb', 'bg', 'og']) {
      expect(names).toContain(kept);
    }
    // The srcset tile saves the largest candidate; the picture tile its 2x source.
    const srcset = all.find((t) => name(t.src) === 's400')!;
    expect(srcset.key).toBe(server.url('page.test', '/img/s1600.png'));
    expect(srcset.meta).toContain('1600 × 1000');
    expect(all.find((t) => name(t.src) === 'p1x')!.key).toBe(
      server.url('page.test', '/img/p2x.png'),
    );
    expect(all.find((t) => name(t.src) === 'og')!.meta).toContain('Page preview image');
    expect(await picker.$eval('#count', (el) => el.textContent)).toBe('0 of 38 selected');
    // Previews: an http: image from the page is shown as an in-page copy (Firefox upgrades
    // insecure images in the extension page, so the URL itself would not load).
    await waitFor(
      picker,
      () =>
        [...document.querySelectorAll<HTMLImageElement>('.frame img')].filter(
          (i) => i.complete && i.naturalWidth > 0,
        ).length >= 33,
      undefined,
    );
    const previews = Object.fromEntries((await tiles(picker)).map((t) => [name(t.src), t.preview]));
    for (const shown of ['g01', 'g29', 's400', 'p1x', 'samea', 'bg', 'og']) {
      expect(previews[shown], shown).toBe(true);
    }

    await recordTileStates(picker);
    await selectTiles(picker, ['g01', 'cors', 'deny']);
    expect(await picker.$eval('#count', (el) => el.textContent)).toBe('3 of 38 selected');
    await pressEnter(harness, picker, '#save');
    // One prompt for the selected images' hosts and the page (Referer); the user denies it.
    const prompt = await answerPickerPrompt(harness.browser, picker, false);
    expect(prompt.shown).toBe(true);
    expect(prompt.domains?.sort()).toEqual(['cors.test', 'deny.test', 'page.test']);

    const after = await settledTiles(picker);
    const byName = Object.fromEntries(after.map((t) => [name(t.src), t]));
    expect(byName.g01).toMatchObject({ state: 'saved', title: 'Saved' });
    expect(byName.cors).toMatchObject({ state: 'saved', title: 'Saved' });
    expect(byName.deny).toMatchObject({
      state: 'failed',
      title: "Couldn't save the image file",
      actions: ['retry', 'screenshot'],
    });
    expect(byName.deny.detail).toContain('deny.test');
    // Nothing else changed state; the summary counts the three.
    expect(after.filter((t) => t.state !== 'idle')).toHaveLength(3);
    expect(await picker.$eval('#summary', (el) => el.textContent)).toBe('Saved: 2. Not saved: 1.');

    // Exactly three items on the server: two files, and the failed one with its page and no file.
    const first = await galleryItems(
      (r) =>
        r.items.length === 3 &&
        [byName.g01.item, byName.cors.item].every((id) => uploaded(r.assets, id, 'original')),
    );
    const g01 = uploaded(first.assets, byName.g01.item, 'original')!;
    expect(g01).toMatchObject({ acquisition: 'page_local', sha256: gallerySha('g01') });
    expect(uploaded(first.assets, byName.cors.item, 'original')).toMatchObject({
      sha256: gallerySha('cors'),
      source_image_url: server.url('cors.test', '/img/cors.png'),
    });
    expect(first.assets.filter((a) => a.item_id === byName.deny.item)).toEqual([]);
    expect(first.items.find((i) => i.id === byName.deny.item)).toMatchObject({
      type: 'image',
      source_url: server.pageUrl,
      source_title: 'Gallery fixture',
    });
    const bytes = await stack.serviceDownload(g01.bucket as string, g01.storage_path as string);
    expect(await sha256Hex(bytes)).toBe(gallerySha('g01'));

    // Retry asks again (a user action in the picker); denied again, it fails again.
    await pressEnter(harness, picker, `${tileSelector('deny')} button[data-action="retry"]`);
    expect((await answerPickerPrompt(harness.browser, picker, false)).shown).toBe(true);
    const retried = (await settledTiles(picker)).find((t) => name(t.src) === 'deny')!;
    expect(retried).toMatchObject({ state: 'failed', item: byName.deny.item });

    await picker.evaluate((s) => {
      document.querySelector<HTMLButtonElement>(`${s} button[data-action="screenshot"]`)!.click();
    }, tileSelector('deny'));
    const shot = (await settledTiles(picker)).find((t) => name(t.src) === 'deny')!;
    expect(shot).toMatchObject({
      state: 'saved',
      title: 'Saved as a screenshot',
      item: byName.deny.item,
    });
    // "Saved" appeared only after each file was stored.
    const states = await tileStates(picker);
    expect(states[byName.deny.src]).toEqual([
      'saving',
      'failed',
      'saving',
      'failed',
      'saving',
      'saved',
    ]);
    expect(states[byName.g01.src]).toEqual(['saving', 'saved']);

    const done = await galleryItems((r) => !!uploaded(r.assets, byName.deny.item, 'screenshot'));
    expect(done.items).toHaveLength(3);
    const screenshot = uploaded(done.assets, byName.deny.item, 'screenshot')!;
    expect(screenshot).toMatchObject({ acquisition: 'screenshot', source_image_url: null });
    const png = await centerPixel(
      await stack.serviceDownload(screenshot.bucket as string, screenshot.storage_path as string),
    );
    expect(png).toMatchObject({ width: 320, height: 200 });
    png.center.forEach((v, i) => expect(Math.abs(v - DENY_COLOR[i])).toBeLessThanOrEqual(2));
    // No unselected image became an item or a file.
    const files = done.assets.map((a) => a.source_image_url).filter(Boolean);
    expect(files.sort()).toEqual(
      [server.url('cors.test', '/img/cors.png'), server.url('page.test', '/img/g01.png')].sort(),
    );
    await picker.evaluate(() => window.close());
  });

  test('allowed hosts: exact bytes by route 2, the same file under two URLs saved once, the chosen collection', async () => {
    // A collection made on another device reaches the extension by sync.
    const device = new SimDevice(stack, 'picker-mac', 'mac');
    const account = await device.install.signInWithPassword(user.email, user.password);
    const collection = uuid7();
    await account.write('collections', collection, { name: 'Gallery picks', sort_key: 'm' });
    await account.sync();
    const control = await harness.openExtensionPage('options/options.html');
    await control.evaluate(() => browser.runtime.sendMessage({ cmd: 'syncNow' }));
    await control.close();

    const picker = await openPicker(harness, gallery);
    await waitFor(
      picker,
      (id) =>
        [...document.querySelectorAll('#collection option')].some(
          (o) => (o as HTMLOptionElement).value === id,
        ),
      collection,
    );
    await picker.evaluate((id) => {
      const select = document.querySelector<HTMLSelectElement>('#collection')!;
      select.value = id;
      select.dispatchEvent(new Event('change'));
    }, collection);
    await selectTiles(picker, ['cdn', 'samea', 'sameb', 's400']);
    await pressEnter(harness, picker, '#save');
    const prompt = await answerPickerPrompt(harness.browser, picker, true);
    expect(prompt.shown).toBe(true);
    expect(prompt.domains?.sort()).toEqual(['cdn.test', 'page.test']);

    const after = await settledTiles(picker);
    const byName = Object.fromEntries(after.map((t) => [name(t.src), t]));
    expect(byName.cdn).toMatchObject({ state: 'saved' });
    expect(byName.s400).toMatchObject({ state: 'saved' });
    expect([byName.samea.state, byName.sameb.state].sort()).toEqual(['duplicate', 'saved']);
    const dup = byName.samea.state === 'duplicate' ? byName.samea : byName.sameb;
    const kept = dup === byName.samea ? byName.sameb : byName.samea;
    expect(dup.title).toBe('Same file as another selected image. Saved one time.');
    expect(dup.item).toBe('');

    const ids = [byName.cdn.item, byName.s400.item, kept.item];
    const r = await galleryItems(
      (res) => res.items.length === 6 && ids.every((id) => uploaded(res.assets, id, 'original')),
    );
    expect(uploaded(r.assets, byName.cdn.item, 'original')).toMatchObject({
      acquisition: 'background_fetch',
      sha256: gallerySha('cdn'),
      source_image_url: server.url('cdn.test', '/img/cdn.png'),
    });
    expect(uploaded(r.assets, byName.s400.item, 'original')).toMatchObject({
      sha256: gallerySha('s1600'),
      width: 1600,
      height: 1000,
    });
    expect(uploaded(r.assets, kept.item, 'original')).toMatchObject({
      sha256: gallerySha('samea'),
    });
    const members = (await stack.select('item_collections', {
      user_id: `eq.${user.id}`,
      collection_id: `eq.${collection}`,
    })) as Row[];
    expect(members.map((m) => m.item_id).sort()).toEqual([...ids].sort());
    await picker.evaluate(() => window.close());
  });
});
