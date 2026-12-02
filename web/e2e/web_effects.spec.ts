// e2e:web_effects (WP-10.64, ADR-0021 §3): bake an effect into a new version with the real effects
// worker. A Mac saves a picture (900 × 600) through the local stack. In the item panel, the
// version strip's "New effect" opens the effects editor; Halftone with its "Big dots" preset is
// saved as a new version: the server gets an `effect` asset (bucket derived, acquisition edit,
// made from the cover, no label, the spec as edit_params, at the picture's own size since it is
// under 2048 px), and once it is uploaded items.shown_asset_id names it and the card loads it.
// "Remake from these settings" reopens the editor on that effect and preset; Delete version
// clears the shown id first and deletes the effect row on the server.
import { uuid7 } from '@saver/extension/sync/hlc';
import { TestStack } from '@saver/extension/sync/testing/stack';
import type { Page } from 'puppeteer-core';
import { afterAll, beforeAll, expect, test } from 'vitest';
import {
  click,
  openCard,
  poll,
  press as pressAim,
  signIn,
  startWeb,
  waitFor,
  type WebHarness,
} from './harness';
import { picture, seedLibrary, type Seeded } from './seed';

const stack = new TestStack();
let seeded: Seeded;
let web: WebHarness;
let page: Page;
let item: string;
let cover: string;
let made: string;
const TITLE = 'Harbour at dusk';
/** registry.ts: Halftone's "Big dots" preset, as edit_params stores it. */
const BIG_DOTS = {
  effect: 'halftone',
  preset: 'big_dots',
  params: { shape: 'dot', cell: 18, angle: 30, contrast: 1.2, inks: ['#3255a4'], paper: '#f4efe4' },
  v: 1,
};

const itemRow = async () => (await stack.select('items', { id: `eq.${item}` }))[0];
const assetRow = async (id: string) => (await stack.select('assets', { id: `eq.${id}` }))[0];
const effects = () => stack.select('assets', { item_id: `eq.${item}`, role: 'eq.effect' });

/**
 * Presses the element `selector` names once it is there, with a real pointer (round 2's review:
 * it called el.click() in the page, no pointer).
 */
async function press(selector: string, timeoutMs?: number): Promise<void> {
  await waitFor(page, (s) => document.querySelector(s) !== null, selector, timeoutMs);
  await pressAim(page, selector);
}

/** Opens the version strip's "…" menu the way a pointer does (Radix opens on pointerdown). */
async function versionMenu(): Promise<void> {
  await page.evaluate(() => {
    document
      .querySelector<HTMLElement>('[data-versions] button[aria-label="More for this version"]')!
      .dispatchEvent(
        new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerType: 'mouse' }),
      );
  });
}

beforeAll(async () => {
  seeded = await seedLibrary(stack, 'web-effects');
  item = uuid7();
  cover = uuid7();
  const { account } = seeded;
  await account.write('items', item, { type: 'image', title: TITLE });
  await account.attachAsset(item, cover, 'original', await picture(900, 600, 200), {
    fields: { width: 900, height: 600 },
    cover: true,
  });
  await account.sync();
  await account.upload();
  await account.sync();
  web = await startWeb();
  page = await web.open('#/all');
  await page.setViewport({ width: 1440, height: 900 });
  await signIn(page, seeded.user);
}, 120_000);

afterAll(async () => {
  await web?.close();
  if (seeded) await stack.deleteUser(seeded.user.id).catch(() => undefined);
});

test('New effect bakes a version with the worker and shows it on the card', async () => {
  await openCard(page, TITLE);
  // A picture with only its original gets the strip, for its New effect tile.
  await press('[data-versions] [data-version-new]');
  await waitFor(page, () => document.querySelector('[data-effects-editor]') !== null, undefined);
  // The preview and the grid's tiles come from the worker.
  await waitFor(
    page,
    () => document.querySelector('[data-effect-preview="riso"]') !== null,
    undefined,
    30_000,
  );
  await press('[data-effect-tile="halftone"]');
  await press('[data-preset="big_dots"]');
  await waitFor(
    page,
    () =>
      document.querySelector('[data-version-name]')?.textContent ===
      'New version: Halftone · Big dots',
    undefined,
  );
  await waitFor(
    page,
    () => document.querySelectorAll('[data-effects-editor] [data-thumb="ready"]').length === 9,
    undefined,
    60_000,
  );
  await press('[data-editor-save]');
  await waitFor(
    page,
    () => document.querySelector('[data-editor-phase="saved"]') !== null,
    undefined,
    90_000,
  );
  const rows = await poll(effects, (r) => r.length === 1 && r[0].state === 'uploaded');
  expect(rows).toHaveLength(1);
  const row = rows[0];
  made = row.id as string;
  expect(row).toMatchObject({
    role: 'effect',
    bucket: 'derived',
    acquisition: 'edit',
    source_asset_id: cover,
    label: null,
    state: 'uploaded',
    width: 900,
    height: 600,
  });
  expect(['image/webp', 'image/png']).toContain(row.mime);
  expect(row.edit_params).toEqual(BIG_DOTS);
  // Shown only once it was uploaded (the server refuses a pending one).
  const shown = await poll(itemRow, (r) => r?.shown_asset_id === made);
  expect(shown.shown_asset_id).toBe(made);
  expect(await page.$eval('[data-editor-phase]', (e) => e.textContent)).toContain(
    'The card now shows this version.',
  );
  await click(page, 'Done');
  await waitFor(page, () => document.querySelector('[data-effects-editor]') === null, undefined);
  await waitFor(
    page,
    (id) =>
      document.querySelector(`[data-versions] [data-on-card][data-version-id="${id}"]`) !== null,
    made,
  );
  // The card loads the version's bytes into the display cache.
  const sha = row.sha256 as string;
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

test('Remake opens the editor on the version’s own settings', async () => {
  await versionMenu();
  await click(page, 'Remake from these settings', '[role="menuitem"]');
  await waitFor(page, () => document.querySelector('[data-effects-editor]') !== null, undefined);
  const state = await page.evaluate(() => ({
    effect: document
      .querySelector('[data-effect-tile][aria-pressed="true"]')
      ?.getAttribute('data-effect-tile'),
    preset: document
      .querySelector('[data-preset][aria-pressed="true"]')
      ?.getAttribute('data-preset'),
    dot: document
      .querySelector('[role="slider"][aria-label="Dot size"]')
      ?.getAttribute('aria-valuetext'),
  }));
  expect(state).toEqual({ effect: 'halftone', preset: 'big_dots', dot: '18 px' });
  // Nothing changed: Esc closes without asking.
  await page.keyboard.press('Escape');
  await waitFor(page, () => document.querySelector('[data-effects-editor]') === null, undefined);
  expect(await effects()).toHaveLength(1);
});

test('Delete version clears the shown id, then deletes the effect on the server', async () => {
  await versionMenu();
  await click(page, 'Delete version', '[role="menuitem"]');
  await click(page, 'Delete version', '[role="dialog"] button');
  const deleted = await poll(
    () => assetRow(made),
    (r) => r?.deleted_at != null,
  );
  expect(deleted.deleted_at).not.toBeNull();
  expect((await itemRow()).shown_asset_id).toBeNull();
  await waitFor(
    page,
    (id) => document.querySelector(`[data-versions] [data-version-id="${id}"]`) === null,
    made,
  );
  expect((await assetRow(cover)).deleted_at).toBeNull();
});
