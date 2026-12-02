// e2e:web_versions (WP-10.63, ADR-0021 §1 and §3): an item's image versions in the item panel.
// A Mac saves a picture and two baked effects of it (role effect, acquisition edit, made from the
// cover, edit_params naming the effect and preset), through the local stack. The panel's strip
// lists Original, "Halftone · Newsprint" and "Riso · Pink & blue" (newest effect first; names from
// the catalog, WP-10.64) with the card's version marked "On card";
// "Show this on the card" writes items.shown_asset_id and the card shows that version; "Use
// original" writes the cover; deleting the version the card shows clears the shown id first and
// then deletes the effect row on the server (the only role a client may delete).
import { createCanvas } from '@napi-rs/canvas';
import { uuid7 } from '@saver/extension/sync/hlc';
import { TestStack } from '@saver/extension/sync/testing/stack';
import type { Page } from 'puppeteer-core';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { click, openCard, poll, signIn, startWeb, waitFor, type WebHarness } from './harness';
import { picture, seedLibrary, type Seeded } from './seed';

const stack = new TestStack();
let seeded: Seeded;
let web: WebHarness;
let page: Page;
let item: string;
let cover: string;
let riso: string;
let halftone: string;
const TITLE = 'Gallery poster';

/** A PNG standing in for a baked effect: flat inks on paper. */
async function effectPng(ink: string): Promise<Uint8Array> {
  const canvas = createCanvas(600, 400);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#f4efe4';
  ctx.fillRect(0, 0, 600, 400);
  ctx.fillStyle = ink;
  for (let y = 10; y < 400; y += 20) for (let x = 10; x < 600; x += 20) ctx.fillRect(x, y, 8, 8);
  return new Uint8Array(canvas.encodeSync('png'));
}

const itemRow = async () => (await stack.select('items', { id: `eq.${item}` }))[0];
const assetRow = async (id: string) => (await stack.select('assets', { id: `eq.${id}` }))[0];

/** Clicks the strip's tile labelled `label`. */
async function pickTile(label: string): Promise<void> {
  await waitFor(
    page,
    (l) =>
      [...document.querySelectorAll('[data-versions] button[data-version-id]')].some(
        (b) => b.querySelector('span.truncate')?.textContent === l,
      ),
    label,
  );
  await page.evaluate((l) => {
    const b = [
      ...document.querySelectorAll<HTMLElement>('[data-versions] button[data-version-id]'),
    ].find((x) => x.querySelector('span.truncate')?.textContent === l)!;
    b.click();
  }, label);
}

/** The strip's labels, in order, and the one marked On card. */
const strip = () =>
  page.evaluate(() => {
    const tiles = [...document.querySelectorAll('[data-versions] button[data-version-id]')];
    return {
      labels: tiles.map((b) => b.querySelector('span.truncate')?.textContent ?? ''),
      onCard:
        tiles.find((b) => b.hasAttribute('data-on-card'))?.getAttribute('data-version-id') ?? null,
    };
  });

beforeAll(async () => {
  seeded = await seedLibrary(stack, 'web-versions');
  item = uuid7();
  cover = uuid7();
  riso = uuid7();
  halftone = uuid7();
  const { account } = seeded;
  await account.write('items', item, { type: 'image', title: TITLE });
  await account.attachAsset(item, cover, 'original', await picture(900, 600, 20), {
    fields: { width: 900, height: 600 },
    cover: true,
  });
  await account.sync();
  await account.upload();
  await account.sync();
  // Two baked effects of the cover (the effects WP's writer; here the Mac's, through the stack).
  for (const [id, effect, preset, ink] of [
    [riso, 'riso', 'pink_blue', '#ff48b0'],
    [halftone, 'halftone', 'newsprint', '#1b1b1b'],
  ] as const) {
    await account.attachAsset(item, id, 'effect', await effectPng(ink), {
      fields: {
        mime: 'image/png',
        acquisition: 'edit',
        width: 600,
        height: 400,
        source_asset_id: cover,
        edit_params: { effect, preset, params: {}, v: 1 },
      },
    });
    await account.sync();
    await account.upload();
    await account.sync();
  }
  const effects = await poll(
    () =>
      stack.select('assets', { item_id: `eq.${item}`, role: 'eq.effect', state: 'eq.uploaded' }),
    (rows) => rows.length === 2,
  );
  expect(effects).toHaveLength(2);
  web = await startWeb();
  page = await web.open('#/all');
  await page.setViewport({ width: 1280, height: 1000 });
  await signIn(page, seeded.user);
}, 120_000);

afterAll(async () => {
  await web?.close();
  if (seeded) await stack.deleteUser(seeded.user.id).catch(() => undefined);
});

test('the item panel lists the versions and marks the one on the card', async () => {
  await openCard(page, TITLE);
  await waitFor(page, () => document.querySelector('[data-versions]') !== null, undefined);
  expect(await strip()).toEqual({
    labels: ['Original', 'Halftone · Newsprint', 'Riso · Pink & blue'],
    onCard: cover,
  });
  expect(await page.$eval('[data-card-shows]', (e) => e.textContent)).toBe('Original');
});

test('Show this on the card makes a version the shown one, on the server and on the card', async () => {
  await pickTile('Riso · Pink & blue');
  await click(page, 'Show this on the card');
  const row = await poll(itemRow, (r) => r?.shown_asset_id === riso);
  expect(row.shown_asset_id).toBe(riso);
  await waitFor(
    page,
    (id) => document.querySelector(`[data-on-card][data-version-id="${id}"]`) !== null,
    riso,
  );
  expect(await page.$eval('[data-card-shows]', (e) => e.textContent)).toBe('Riso · Pink & blue');
  // The card loads the version's bytes into the display cache.
  const sha = (await assetRow(riso)).sha256 as string;
  const cached = await poll(
    () =>
      page.evaluate(
        async (uid, s) => {
          const cache = await caches.open(`saver-web-blobs-${uid}`);
          return !!(await cache.match(`${location.origin}/__saver-cache/${s}`));
        },
        seeded.user.id,
        sha,
      ),
    (hit) => hit,
    30_000,
  );
  expect(cached).toBe(true);
});

test('Use original shows the cover again (shown_asset_id = the cover)', async () => {
  await click(page, 'Use original');
  const row = await poll(itemRow, (r) => r?.shown_asset_id === cover);
  expect(row.shown_asset_id).toBe(cover);
  await waitFor(
    page,
    (id) => document.querySelector(`[data-on-card][data-version-id="${id}"]`) !== null,
    cover,
  );
});

test('deleting the version on the card clears the shown id, then deletes the effect', async () => {
  await pickTile('Halftone · Newsprint');
  await click(page, 'Show this on the card');
  await poll(itemRow, (r) => r?.shown_asset_id === halftone);
  await page.evaluate(() => {
    const trigger = document.querySelector<HTMLElement>(
      '[data-versions] button[aria-label="More for this version"]',
    )!;
    trigger.dispatchEvent(
      new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerType: 'mouse' }),
    );
  });
  await click(page, 'Delete version', '[role="menuitem"]');
  await click(page, 'Delete version', '[role="dialog"] button');
  const deleted = await poll(
    () => assetRow(halftone),
    (r) => r?.deleted_at != null,
  );
  expect(deleted.deleted_at).not.toBeNull();
  const row = await itemRow();
  expect(row.shown_asset_id).toBeNull();
  await waitFor(
    page,
    (id) => document.querySelector(`[data-versions] [data-version-id="${id}"]`) === null,
    halftone,
  );
  expect((await strip()).labels).toEqual(['Original', 'Riso · Pink & blue']);
  // The original and the other effect stay.
  expect((await assetRow(cover)).deleted_at).toBeNull();
  expect((await assetRow(riso)).deleted_at).toBeNull();
});
