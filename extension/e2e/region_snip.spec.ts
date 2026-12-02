// e2e:region_snip (WP-2.19, CAP-04, CAP-06, TEST-02): the in-page region snip in Firefox at
// devicePixelRatio 2 (layout.css.devPixelsPerPx).
// - Escape on the crosshair, and Cancel or Escape on the preview, save nothing and leave no draft.
// - On a scrolled page the saved image is exactly the dragged region at the device pixel ratio
//   (every pixel's cell is checked against the fixture's color rule), with its caption, tags and
//   collection, as role `screenshot`.
// - At 150% page zoom the image is the region at devicePixelRatio 3.
// - A snip that was not saved opens again at the next snip command, and Save makes one item.
// Alt+Shift+S is pressed as trusted key events (chrome.ts); the drag and the buttons are BiDi
// mouse input in the page, so they are trusted events too.
import { createCanvas, loadImage } from '@napi-rs/canvas';
import type { Page } from 'puppeteer-core';
import { afterAll, afterEach, beforeAll, expect, test } from 'vitest';
import { uuid7 } from '../src/sync/hlc';
import { SimDevice } from '../src/sync/testing/runner';
import { TestStack, type ScenarioUser } from '../src/sync/testing/stack';
import { extensionLog, poll } from './acquire_helpers';
import { chromeEvaluate, pressShortcut } from './chrome';
import { startHarness, waitFor, type Harness } from './harness';

const stack = new TestStack();
const SHORTCUT = 'Alt+Shift+S';
const DPR = 2;
const CELL = 50;
let user: ScenarioUser;
let harness: Harness;
let options: Page;
let page: Page;
let pageUrl: string;
let collectionId: string;

type Row = Record<string, unknown>;
interface Point {
  x: number;
  y: number;
}

beforeAll(async () => {
  user = await stack.createUser('snip');
  // A collection made on another device, so the preview lists it after a sync.
  const mac = new SimDevice(stack, 'mac-snip', 'mac');
  const account = await mac.install.signInWithPassword(user.email, user.password);
  collectionId = uuid7();
  await account.write('collections', collectionId, { name: 'Workshop', sort_key: 'm' });
  await account.sync();
  mac.install.close();

  harness = await startHarness({ prefs: { 'layout.css.devPixelsPerPx': String(DPR) } });
  options = await harness.openExtensionPage('options/options.html');
  await waitFor(options, () => document.querySelector('#dev-email') !== null, undefined);
  await options.evaluate(
    (email, password) => {
      document.querySelector<HTMLInputElement>('#dev-email')!.value = email;
      document.querySelector<HTMLInputElement>('#dev-password')!.value = password;
      document.querySelector<HTMLButtonElement>('#dev-submit')!.click();
    },
    user.email,
    user.password,
  );
  await waitFor(
    options,
    (email) => document.querySelector('#account-status')?.textContent?.includes(email) ?? false,
    user.email,
  );
  page = await harness.browser.newPage();
  pageUrl = harness.fixtureUrl('snip/pattern.html');
});

afterEach(async (ctx) => {
  if (ctx.task.result?.state === 'fail' && harness) {
    console.log(await extensionLog(harness, 40));
  }
});

afterAll(async () => {
  await harness?.close();
  if (user) await stack.deleteUser(user.id).catch(() => undefined);
});

const select = (table: string, filter: Record<string, string>) =>
  stack.select(table, { user_id: `eq.${user.id}`, ...filter }) as Promise<Row[]>;

async function openPattern(scroll: Point = { x: 0, y: 0 }): Promise<void> {
  await page.goto(pageUrl);
  await page.evaluate((s) => window.scrollTo(s.x, s.y), scroll);
  await waitFor(page, (s) => scrollX === s.x && scrollY === s.y, scroll);
}

async function startSnip(): Promise<void> {
  await page.bringToFront();
  await pressShortcut(harness.browser, SHORTCUT);
  await waitFor(page, () => document.getElementById('saver-snip-overlay') !== null, undefined);
}

async function drag(from: Point, to: Point): Promise<void> {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move((from.x + to.x) / 2, (from.y + to.y) / 2);
  await page.mouse.move(to.x, to.y);
  await page.mouse.up();
}

/** The preview's draft id once it shows. */
async function previewDraft(): Promise<string> {
  await waitFor(
    page,
    () =>
      !!document
        .getElementById('saver-snip-preview')
        ?.shadowRoot?.querySelector('.card[data-draft]'),
    undefined,
  );
  return page.evaluate(
    () =>
      document
        .getElementById('saver-snip-preview')!
        .shadowRoot!.querySelector<HTMLElement>('.card')!.dataset.draft!,
  );
}

function previewText(selector: string): Promise<string | null> {
  return page.evaluate(
    (s) =>
      document.getElementById('saver-snip-preview')?.shadowRoot?.querySelector(s)?.textContent ??
      null,
    selector,
  );
}

async function clickPreview(selector: string): Promise<void> {
  const point = await page.evaluate((s) => {
    const el = document
      .getElementById('saver-snip-preview')
      ?.shadowRoot?.querySelector<HTMLElement>(s);
    if (!el) return null;
    el.scrollIntoView({ block: 'nearest' });
    const r = el.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  }, selector);
  if (!point) throw new Error(`the preview has no ${selector}`);
  await page.mouse.click(point.x, point.y);
}

async function previewGone(): Promise<void> {
  await waitFor(page, () => document.getElementById('saver-snip-preview') === null, undefined);
}

/** The snip drafts in the extension's drafts database. */
function snipDrafts(): Promise<{ id: string; url: string; body: string }[]> {
  return options.evaluate(
    () =>
      new Promise<{ id: string; url: string; body: string }[]>((resolve, reject) => {
        const open = indexedDB.open('saver-drafts');
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const db = open.result;
          if (!db.objectStoreNames.contains('drafts')) {
            db.close();
            resolve([]);
            return;
          }
          const all = db.transaction('drafts').objectStore('drafts').getAll();
          all.onsuccess = () => {
            db.close();
            resolve(
              (all.result as { id: string; kind: string; url: string; body: string }[])
                .filter((d) => d.kind === 'snip')
                .map(({ id, url, body }) => ({ id, url, body })),
            );
          };
          all.onerror = () => reject(all.error);
        };
      }),
  );
}

function syncNow(): Promise<unknown> {
  return options.evaluate(() => browser.runtime.sendMessage({ cmd: 'syncNow' }));
}

/** The cell color rule of snip/pattern.html at a page CSS px position. */
function cellColor(x: number, y: number): [number, number, number] {
  const c = Math.floor(x / CELL);
  const r = Math.floor(y / CELL);
  return [c * 12 + 10, r * 6 + 10, (c + r) % 2 ? 220 : 40];
}

/**
 * Decodes the PNG and checks its size and pixels against the region (page CSS px) at `dpr`.
 * Pixels within 1 device px of a cell edge are skipped (resampling at fractional scales).
 */
async function expectRegion(
  png: Uint8Array,
  region: Point & { w: number; h: number },
  dpr: number,
) {
  const image = await loadImage(Buffer.from(png));
  expect({ width: image.width, height: image.height }).toEqual({
    width: Math.round(region.w * dpr),
    height: Math.round(region.h * dpr),
  });
  const canvas = createCanvas(image.width, image.height);
  const ctx = canvas.getContext('2d');
  ctx.drawImage(image, 0, 0);
  const data = ctx.getImageData(0, 0, image.width, image.height).data;
  let checked = 0;
  const wrong: string[] = [];
  for (let py = 0; py < image.height; py += 3) {
    for (let px = 0; px < image.width; px += 3) {
      const x = region.x + (px + 0.5) / dpr;
      const y = region.y + (py + 0.5) / dpr;
      const nearEdge = (v: number) => {
        const m = v % CELL;
        return m * dpr < 1.5 || (CELL - m) * dpr < 1.5;
      };
      if (nearEdge(x) || nearEdge(y)) continue;
      const i = (py * image.width + px) * 4;
      const got = [data[i], data[i + 1], data[i + 2]];
      const want = cellColor(x, y);
      checked++;
      if (got.some((v, k) => Math.abs(v - want[k]) > 3) && wrong.length < 5) {
        wrong.push(`(${px},${py}) got ${got.join(',')} want ${want.join(',')}`);
      }
    }
  }
  expect(wrong).toEqual([]);
  expect(checked).toBeGreaterThan(100);
  // The first and last rows and columns are in the region's edge cells (no row or column of the
  // neighbors).
  const at = (px: number, py: number) => {
    const i = (py * image.width + px) * 4;
    return [data[i], data[i + 1], data[i + 2]];
  };
  const inset = Math.ceil(dpr);
  expect(at(inset, inset)).toEqual(cellColor(region.x + 1, region.y + 1));
  expect(at(image.width - 1 - inset, image.height - 1 - inset)).toEqual(
    cellColor(region.x + region.w - 1, region.y + region.h - 1),
  );
}

async function serverSnips(): Promise<Row[]> {
  return select('items', { type: 'eq.snip' });
}

test('Escape on the crosshair, a click, and Cancel or Escape on the preview save nothing', async () => {
  await openPattern();
  expect(await page.evaluate(() => devicePixelRatio)).toBe(DPR);

  await startSnip();
  await page.keyboard.press('Escape');
  await waitFor(page, () => document.getElementById('saver-snip-overlay') === null, undefined);

  // A click without a drag keeps the crosshair.
  await startSnip();
  await page.mouse.click(200, 200);
  await new Promise((resolve) => setTimeout(resolve, 300));
  expect(await page.evaluate(() => !!document.getElementById('saver-snip-overlay'))).toBe(true);
  await page.keyboard.press('Escape');
  await waitFor(page, () => document.getElementById('saver-snip-overlay') === null, undefined);
  expect(await snipDrafts()).toEqual([]);

  // Cancel in the preview discards the draft.
  await startSnip();
  await drag({ x: 60, y: 60 }, { x: 160, y: 140 });
  const first = await previewDraft();
  expect((await snipDrafts()).map((d) => d.id)).toEqual([first]);
  expect(await previewText('.badge')).toBe('Screenshot');
  await clickPreview('button[data-action="cancel"]');
  await previewGone();
  await poll(snipDrafts, (d) => d.length === 0);

  // Escape in the preview (the caption has the focus) discards it too.
  await startSnip();
  await drag({ x: 60, y: 60 }, { x: 160, y: 140 });
  await previewDraft();
  await page.keyboard.type('not kept');
  await page.keyboard.press('Escape');
  await previewGone();
  await poll(snipDrafts, (d) => d.length === 0);

  await syncNow();
  expect(await serverSnips()).toEqual([]);
});

test('on a scrolled page the saved snip is the region at device pixel ratio, with caption, tags and collection', async () => {
  // The preview lists the collection from the other device after this sync.
  await syncNow();
  const scroll = { x: 75, y: 400 };
  await openPattern(scroll);
  await startSnip();
  // Viewport (25,100)-(225,250) is page (100,500)-(300,650): columns 2-5, rows 10-12.
  await drag({ x: 25, y: 100 }, { x: 225, y: 250 });
  const draftId = await previewDraft();
  expect(await previewText('[data-info="size"]')).toBe('400 × 300 px');
  expect(await previewText('.badge')).toBe('Screenshot');
  // The preview shows the captured region: image px (230,170) is page px (215.25,585.25).
  const previewPixel = () =>
    page.evaluate(() => {
      const canvas = document
        .getElementById('saver-snip-preview')!
        .shadowRoot!.querySelector<HTMLCanvasElement>('canvas.shot')!;
      return [...canvas.getContext('2d')!.getImageData(230, 170, 1, 1).data];
    });
  const pixel = await poll(previewPixel, (p) => p[3] === 255);
  expect(pixel.slice(0, 3)).toEqual(cellColor(215.25, 585.25));

  const caption = 'Walnut leg joint, left side';
  await page.keyboard.type(caption);
  await clickPreview('[data-field="tags"]');
  await page.keyboard.type('joinery, walnut');
  await page.evaluate((id) => {
    const s = document
      .getElementById('saver-snip-preview')!
      .shadowRoot!.querySelector<HTMLSelectElement>('[data-field="collection"]')!;
    s.value = id;
    s.dispatchEvent(new Event('change'));
  }, collectionId);
  // The caption is in the draft before Save.
  await poll(snipDrafts, (d) => d.some((x) => x.id === draftId && x.body === caption));

  await clickPreview('button[data-action="save"]');
  await waitFor(
    page,
    (id) =>
      document.getElementById('saver-snip-preview')?.shadowRoot?.querySelector<HTMLElement>('.card')
        ?.dataset.saved === id,
    draftId,
  );
  expect(await previewText('[data-info="status"]')).toBe('Saved on this device.');
  expect(await snipDrafts()).toEqual([]);

  const [item] = await poll(serverSnips, (rows) => rows.length === 1);
  expect(item).toMatchObject({
    id: draftId,
    type: 'snip',
    captured_by: 'extension',
    title: null,
    source_url: pageUrl,
    source_title: 'Snip pattern',
    source_domain: '127.0.0.1',
    body_md: caption,
  });
  const assets = await poll(
    () => select('assets', { item_id: `eq.${draftId}` }),
    (rows) => rows.length === 2 && rows.every((a) => a.state === 'uploaded'),
  );
  const shot = assets.find((a) => a.role === 'screenshot')!;
  expect(shot).toMatchObject({
    acquisition: 'screenshot',
    mime: 'image/png',
    width: 400,
    height: 300,
    bucket: 'originals',
    source_image_url: null,
  });
  expect(assets.map((a) => a.role).sort()).toEqual(['screenshot', 'thumbnail']);
  expect(item.cover_asset_id).toBe(shot.id);
  const png = await stack.serviceDownload('originals', shot.storage_path as string);
  await expectRegion(png, { x: 100, y: 500, w: 200, h: 150 }, DPR);

  const tags = await select('item_tags', { item_id: `eq.${draftId}` });
  expect(tags.map((t) => t.tag).sort()).toEqual(['joinery', 'walnut']);
  const links = await select('item_collections', { item_id: `eq.${draftId}` });
  expect(links.map((l) => l.collection_id)).toEqual([collectionId]);
});

test('at 150% page zoom the image is the region at devicePixelRatio 3', async () => {
  await openPattern();
  await page.bringToFront();
  await chromeEvaluate(
    harness.browser,
    `ZoomManager.setZoomForBrowser(gBrowser.selectedBrowser, 1.5); return true;`,
  );
  try {
    await waitFor(page, () => devicePixelRatio === 3, undefined);
    await startSnip();
    // Page CSS px (100,100)-(250,200): columns 2-4, rows 2-3.
    await drag({ x: 100, y: 100 }, { x: 250, y: 200 });
    const draftId = await previewDraft();
    expect(await previewText('[data-info="size"]')).toBe('450 × 300 px');
    await clickPreview('button[data-action="save"]');
    await waitFor(
      page,
      (id) =>
        document
          .getElementById('saver-snip-preview')
          ?.shadowRoot?.querySelector<HTMLElement>('.card')?.dataset.saved === id,
      draftId,
    );
    const [shot] = await poll(
      () => select('assets', { item_id: `eq.${draftId}`, role: 'eq.screenshot' }),
      (rows) => rows[0]?.state === 'uploaded',
    );
    expect(shot).toMatchObject({ width: 450, height: 300 });
    const png = await stack.serviceDownload('originals', shot.storage_path as string);
    await expectRegion(png, { x: 100, y: 100, w: 150, h: 100 }, 3);
    // No caption: the item has no note.
    const [item] = await select('items', { id: `eq.${draftId}` });
    expect(item.body_md ?? null).toBeNull();
  } finally {
    await chromeEvaluate(
      harness.browser,
      `ZoomManager.setZoomForBrowser(gBrowser.selectedBrowser, 1); return true;`,
    );
  }
});

test('a snip that was not saved opens again at the next snip command; Save makes one item', async () => {
  expect(await snipDrafts()).toEqual([]);
  const before = (await serverSnips()).length;
  await openPattern();
  await startSnip();
  await drag({ x: 300, y: 50 }, { x: 400, y: 150 });
  const draftId = await previewDraft();
  await page.keyboard.type('kept for later');
  await poll(snipDrafts, (d) => d.some((x) => x.id === draftId && x.body === 'kept for later'));

  // The page goes away with the preview open: the draft stays.
  await page.goto(harness.fixtureUrl('index.html'));
  expect((await snipDrafts()).map((d) => d.id)).toEqual([draftId]);

  await page.bringToFront();
  await pressShortcut(harness.browser, SHORTCUT);
  expect(await previewDraft()).toBe(draftId);
  expect(await previewText('.title')).toBe('Unfinished snip');
  expect(
    await page.evaluate(
      () =>
        document
          .getElementById('saver-snip-preview')!
          .shadowRoot!.querySelector<HTMLTextAreaElement>('[data-field="caption"]')!.value,
    ),
  ).toBe('kept for later');
  await clickPreview('button[data-action="save"]');
  await waitFor(
    page,
    (id) =>
      document.getElementById('saver-snip-preview')?.shadowRoot?.querySelector<HTMLElement>('.card')
        ?.dataset.saved === id,
    draftId,
  );
  const rows = await poll(serverSnips, (r) => r.length === before + 1);
  const item = rows.find((r) => r.id === draftId)!;
  // The source is the page of the snip, not the page where it opened again.
  expect(item).toMatchObject({ source_url: pageUrl, body_md: 'kept for later' });
  expect(await snipDrafts()).toEqual([]);
});
