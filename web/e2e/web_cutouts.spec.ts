// e2e:web_cutouts (WP-10.18, ADR-0014; WP-10.63, ADR-0021 §2): the web library cuts out product
// photos through the hosted `cutout` function. A Mac saves a product whose cover is a red mug on a
// white backdrop; the server queues its polish job. Nothing asks before cut-outs run (the user,
// 2026-12-01: "why would it NOT be on?"): with the setting the user's browser held while the
// consent card showed, the tab cuts out on its own, and Settings' one switch is the way off. The
// e2e build (`--mode e2e`) starts with cut-outs off, as no other spec serves the cutout function;
// the production default (on, with nothing stored) is vitest:cutout_consent's. The tab claims the
// job with polish_claim_mine, sends the working image to the real cutout function (served by Deno
// on this machine, talking to the local stack; cutout_function.ts), which asks a stub of fal.ai
// (never fal itself) for the mask; the worker treats it, uploads the raw cut-out and the card image
// to derived/{uid}/{sha256} and completes the job: the server then has a `cutout` version (the
// cover's RGB, the mask's alpha, at the cover's size, made from the cover) and the polished asset
// made from it (WebP or PNG, a square of at most 1024 px, acquisition worker), and polish_state
// ready; the sync brings them back and the card loads the cut-out into this browser's display
// cache. The original stays the cover. A padding change composes again from the stored cut-out,
// with no second call to fal.
import type { Page } from 'puppeteer-core';
import { createCanvas } from '@napi-rs/canvas';
import { uuid7 } from '@saver/extension/sync/hlc';
import { TestStack } from '@saver/extension/sync/testing/stack';
import { afterAll, beforeAll, expect, test } from 'vitest';
import {
  startCutoutFunction,
  startFalStub,
  type CutoutFunction,
  type FalStub,
} from './cutout_function';
import {
  accountMenu,
  findCard,
  hasText,
  ORIGIN,
  poll,
  press,
  signIn,
  startWeb,
  type WebHarness,
} from './harness';
import { seedLibrary, type Seeded } from './seed';

const stack = new TestStack();
let seeded: Seeded;
let web: WebHarness;
let page: Page;
let mug: string;
let cover: string;
let fal: FalStub;
/** fal's calls for the mug (800 × 600): the seeded library's other products are cut out too. */
const mugCalls = () => fal.calls.filter((c) => c.image?.width === 800 && c.image?.height === 600);
let fn: CutoutFunction;
const TITLE = 'Speckled red mug';

/** A product photo: a red mug (body and handle) on a white studio backdrop. */
async function mugPhoto(): Promise<Uint8Array> {
  const canvas = createCanvas(800, 600);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, 800, 600);
  ctx.fillStyle = '#c0392b';
  ctx.fillRect(300, 180, 180, 240);
  ctx.lineWidth = 26;
  ctx.strokeStyle = '#c0392b';
  ctx.beginPath();
  ctx.arc(480, 300, 55, -Math.PI / 2, Math.PI / 2);
  ctx.stroke();
  return new Uint8Array(await canvas.encode('jpeg', 92));
}

beforeAll(async () => {
  seeded = await seedLibrary(stack, 'web-cutouts');
  mug = uuid7();
  cover = uuid7();
  await seeded.account.write('items', mug, { type: 'product', title: TITLE });
  await seeded.account.write('product_details', mug, { price: 18, currency: 'USD' });
  await seeded.account.attachAsset(mug, cover, 'original', await mugPhoto(), {
    fields: { width: 800, height: 600 },
    cover: true,
  });
  await seeded.account.sync();
  await seeded.account.upload();
  await seeded.account.sync();
  // The cover is uploaded: the server's polish job is queued.
  const details = await poll(
    () => stack.select('product_details', { id: `eq.${mug}` }),
    (rows) => rows[0]?.polish_state === 'pending',
  );
  expect(details[0]?.polish_state).toBe('pending');
  fal = await startFalStub();
  fn = await startCutoutFunction(fal.url, ORIGIN);
  web = await startWeb();
  page = await web.open('#/all');
  // Desktop first (F16): the card's picture loads as it comes into view.
  await page.setViewport({ width: 1280, height: 1000 });
  await signIn(page, seeded.user);
}, 120_000);

afterAll(async () => {
  await web?.close();
  await fn?.close();
  await fal?.close();
  if (seeded) await stack.deleteUser(seeded.user.id).catch(() => undefined);
});

/**
 * Puts `value` in this browser's stored cut-out setting (WebLocalDB `saver-web-prefs-<uid>`, key
 * `cutouts`), as an earlier build left it.
 */
async function storeCutoutSetting(userId: string, value: Record<string, unknown>) {
  await page.evaluate(
    (name, v) =>
      new Promise<void>((resolve, reject) => {
        const open = indexedDB.open(name);
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const db = open.result;
          const tx = db.transaction('prefs', 'readwrite');
          tx.objectStore('prefs').put({ key: 'cutouts', value: v });
          tx.oncomplete = () => {
            db.close();
            resolve();
          };
          tx.onerror = () => reject(tx.error);
        };
      }),
    `saver-web-prefs-${userId}`,
    value,
  );
}

/** The consent card of 2026-11-17 to 2026-12-01, by its mark or its words. */
const consentShown = () =>
  page.evaluate(
    () =>
      !!document.querySelector('[data-cutout-consent]') || /fal\.ai/i.test(document.body.innerText),
  );

test('a library with products asks nothing: the tab starts cutting out on its own', async () => {
  // The user, 2026-12-01, of the "Cut out product photos with fal.ai?" card: "gets prompted EVERY
  // fkn time. why would it NOT be on?". The e2e build starts with cut-outs off (no other spec
  // serves the cutout function), so this browser holds the setting the user's browser held while
  // the card showed: on, never answered. The production build runs with nothing stored at all
  // (vitest:cutout_consent).
  await findCard(page, TITLE);
  await storeCutoutSetting(seeded.user.id, { enabled: true, agreed: false });
  await page.reload();
  await findCard(page, TITLE);
  // Settings are read as the library opens, and the queue looks for work at once: either fal is
  // called for the mug or the card shows. Nothing was pressed and Settings was never opened.
  const first = await poll(
    async () => ({ card: await consentShown(), calls: mugCalls().length }),
    (s) => s.card || s.calls > 0,
    60_000,
  );
  expect(first.card).toBe(false);
  expect(first.calls).toBeGreaterThan(0);
  expect(await consentShown()).toBe(false);
});

test('the tab cuts the cover out through the cutout function and stores the cut-out and the card image', async () => {
  const polished = await poll(
    () => stack.select('assets', { item_id: `eq.${mug}`, role: 'eq.polished' }),
    (rows) => rows.length > 0,
    60_000,
  );
  if (polished.length === 0) {
    // What went wrong, for the failure: the function's log, fal's calls, the queue's status.
    const status = await page.evaluate(
      () => document.querySelector('[data-cutout-phase]')?.textContent ?? null,
    );
    throw new Error(
      `no polished asset; fal calls ${fal.calls.length}; status ${String(status)}\n` +
        `cutout function:\n${fn.log.join('')}`,
    );
  }
  expect(polished).toHaveLength(1);
  const asset = polished[0];
  // One call to fal (the stub), as the function makes it: the working image as a JPEG data URI,
  // BiRefNet v2 with fal's storage off, the stub's key.
  expect(mugCalls()).toHaveLength(1);
  const call = mugCalls()[0];
  expect(call.path).toMatch(/\/fal-ai\/birefnet\/v2$/);
  expect(call.authorization).toBe('Key e2e-fal-stub');
  expect(call.storeIo).toBe('0');
  expect(call.lifecycle).toBeTruthy();
  expect(call.body).toMatchObject({
    operating_resolution: '1024x1024',
    output_format: 'png',
    sync_mode: true,
    mask_only: true,
  });
  expect(call.image?.mime).toBe('image/jpeg');
  // The raw cut-out version: made from the cover, at the working size, by this run.
  const cuts = await stack.select('assets', { item_id: `eq.${mug}`, role: 'eq.cutout' });
  expect(cuts).toHaveLength(1);
  const cut = cuts[0];
  expect(cut).toMatchObject({
    bucket: 'derived',
    state: 'uploaded',
    source_asset_id: cover,
    width: 800,
    height: 600,
    storage_path: `${seeded.user.id}/${cut.sha256 as string}`,
  });
  expect(cut.edit_params).toMatchObject({ run: 0, model: 'fal-birefnet-v2' });
  expect(asset.source_asset_id).toBe(cut.id);
  // The cut-out keeps the cover's colours (SHOP-07): the mug is opaque red, the backdrop clear.
  const { loadImage } = await import('@napi-rs/canvas');
  const rawImg = await loadImage(
    Buffer.from(await stack.serviceDownload('derived', cut.storage_path as string)),
  );
  const rc = createCanvas(rawImg.width, rawImg.height);
  rc.getContext('2d').drawImage(rawImg, 0, 0);
  expect(rc.getContext('2d').getImageData(10, 10, 1, 1).data[3]).toBe(0);
  const mugPx = rc.getContext('2d').getImageData(390, 300, 1, 1).data;
  expect(mugPx[3]).toBe(255);
  expect(mugPx[0]).toBeGreaterThan(150);
  expect(mugPx[1]).toBeLessThan(90);
  expect(asset).toMatchObject({
    acquisition: 'worker',
    bucket: 'derived',
    state: 'uploaded',
    storage_path: `${seeded.user.id}/${asset.sha256 as string}`,
  });
  // A square of at most 1024 px: smaller when the subject would be upscaled past its source
  // (phase-6 QA #9), as the test photo's is.
  expect(asset.width).toBe(asset.height);
  expect(Number(asset.width)).toBeLessThanOrEqual(1024);
  expect(Number(asset.width)).toBeGreaterThanOrEqual(256);
  expect(['image/webp', 'image/png']).toContain(asset.mime);
  const [details] = await stack.select('product_details', { id: `eq.${mug}` });
  expect(details.polish_state).toBe('ready');
  const [item] = await stack.select('items', { id: `eq.${mug}` });
  expect(item.cover_asset_id).toBe(cover); // the original stays the cover
  // The image is a transparent square: its corner is see-through.
  const bytes = await stack.serviceDownload('derived', asset.storage_path as string);
  expect(bytes.length).toBe(Number(asset.bytes));
  const img = await loadImage(Buffer.from(bytes));
  const c = createCanvas(img.width, img.height);
  c.getContext('2d').drawImage(img, 0, 0);
  expect(c.getContext('2d').getImageData(2, 2, 1, 1).data[3]).toBe(0);
  expect(img.width).toBe(Number(asset.width));
  const mid = img.width >> 1;
  expect(c.getContext('2d').getImageData(mid, mid, 1, 1).data[3]).toBe(255);

  // The sync brings the asset back and the card loads the cut-out into the display cache.
  await findCard(page, TITLE);
  const cached = await poll(
    () =>
      page.evaluate(
        async (uid, sha) => {
          const cache = await caches.open(`saver-web-blobs-${uid}`);
          return !!(await cache.match(`${location.origin}/__saver-cache/${sha}`));
        },
        seeded.user.id,
        asset.sha256 as string,
      ),
    (hit) => hit,
    60_000,
  );
  expect(cached).toBe(true);
});

test('a padding change composes again from the stored cut-out, with no second call to fal', async () => {
  const [cut] = await stack.select('assets', { item_id: `eq.${mug}`, role: 'eq.cutout' });
  await seeded.account.write('product_details', mug, { polish_params: { padding_pct: 20 } });
  await seeded.account.sync();
  const polished = await poll(
    () => stack.select('assets', { item_id: `eq.${mug}`, role: 'eq.polished' }),
    (rows) => rows.length > 1,
    60_000,
  );
  const newest = polished.sort((a, b) =>
    String(b.created_at).localeCompare(String(a.created_at)),
  )[0];
  expect(newest.source_asset_id).toBe(cut.id);
  expect(mugCalls()).toHaveLength(1);
  const cuts = await stack.select('assets', { item_id: `eq.${mug}`, role: 'eq.cutout' });
  expect(cuts).toHaveLength(1);
  await poll(
    () => stack.select('product_details', { id: `eq.${mug}` }),
    (rows) => rows[0]?.polish_state === 'ready',
  );
});

test('a failing fal is a passing failure: the job waits for its backoff, nothing is stored', async () => {
  fal.status = 500;
  await seeded.account.write('product_details', mug, { polish_params: { run: 1 } });
  await seeded.account.sync();
  await poll(
    () => Promise.resolve(mugCalls().length),
    (n) => n === 2,
    60_000,
  );
  // The function answered 502 (passing): the tab failed the job as passing, so it stays queued.
  await new Promise((r) => setTimeout(r, 2000));
  const [details] = await stack.select('product_details', { id: `eq.${mug}` });
  expect(details.polish_state).toBe('pending');
  const cuts = await stack.select('assets', { item_id: `eq.${mug}`, role: 'eq.cutout' });
  expect(cuts).toHaveLength(1);
  const polished = await stack.select('assets', { item_id: `eq.${mug}`, role: 'eq.polished' });
  expect(polished).toHaveLength(2);
  fal.status = 200;
});

test('Settings is one switch: turning it off stops cut-outs, and off holds across a reload', async () => {
  const SWITCH = '[data-testid="cutout-settings"] button[role="switch"]';
  const switches = () =>
    page.evaluate(
      (s) => [...document.querySelectorAll(s)].map((e) => e.getAttribute('aria-checked')),
      SWITCH,
    );
  await accountMenu(page, 'Settings');
  await hasText(page, 'Product cut-outs');
  expect(await switches()).toEqual(['true']);
  expect(await consentShown()).toBe(false);
  // A real click on the switch.
  await press(page, SWITCH);
  expect(await poll(switches, (s) => s[0] === 'false')).toEqual(['false']);
  await page.keyboard.press('Escape');
  // Off: a new run of the mug waits; fal is not called.
  const before = mugCalls().length;
  await seeded.account.write('product_details', mug, { polish_params: { run: 2 } });
  await seeded.account.sync();
  await new Promise((r) => setTimeout(r, 4000));
  expect(mugCalls()).toHaveLength(before);
  // Off holds across a reload, and nothing asks.
  await page.reload();
  await findCard(page, TITLE);
  await accountMenu(page, 'Settings');
  await hasText(page, 'Product cut-outs');
  expect(await switches()).toEqual(['false']);
  expect(await consentShown()).toBe(false);
  await page.keyboard.press('Escape');
});
