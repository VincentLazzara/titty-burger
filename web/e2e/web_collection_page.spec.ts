// e2e:web_collection_page (WP-10.15, ADR-0013 §3, LIB-14): a collection opens as a page the user
// arranges. Make a row, drag two items into it with the pointer and reorder them, add a heading
// and a divider, pick a style, reload: all kept. A second browser's move (a simulated web device
// writing a place) arrives. Undo reverses a move. The drags are real pointer gestures (Puppeteer's
// mouse over WebDriver BiDi), so dnd-kit's sensors, the live order and the drop all run.
//
// The style step needs the Style panel of Stage B (inspector/StylePanel.tsx with the style
// gallery's preset buttons, named after pagePreset.* in en.json).
import { SimDevice } from '@saver/extension/sync/testing/runner';
import { TestStack } from '@saver/extension/sync/testing/stack';
import type { Page } from 'puppeteer-core';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { placeId } from '../src/core/page/ids';
import { click, poll, signIn, startWeb, waitFor, type WebHarness } from './harness';
import { seedLibrary, type Seeded } from './seed';

const stack = new TestStack();
let seeded: Seeded;
let web: WebHarness | undefined;
let page: Page;

const TRAM = 'Tram 28 at dusk';
const TILES = 'Azulejo tiles, Alfama';
const MAP = 'Lisbon tram map';
const ROW = 'Best of Lisbon';

beforeAll(async () => {
  seeded = await seedLibrary(stack, 'web-collection-page');
  web = await startWeb();
  page = await web.open(`#/c/${seeded.ids.trip}`);
  // Room for a row and the cards under it on one screen, as on a laptop.
  await page.setViewport({ width: 1280, height: 1000 });
  await signIn(page, seeded.user);
  await waitFor(page, () => document.querySelector('[data-page]') !== null, undefined, 30_000);
});

afterAll(async () => {
  await web?.close();
  if (seeded) await stack.deleteUser(seeded.user.id).catch(() => undefined);
});

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** A card on the page, by its title. */
const cardSel = (title: string) => `[data-cell] [data-item][aria-label="${title}"]`;

/** The titles of the cards in a container (a row id or `rest`), in order. */
const titlesIn = (container: string) =>
  page.evaluate(
    (id) =>
      [...document.querySelectorAll(`[data-container="${id}"] [data-cell] [data-item]`)].map((e) =>
        e.getAttribute('aria-label'),
      ),
    container,
  );

/** The id of the first row block. */
const firstRow = () =>
  page.evaluate(
    () =>
      document
        .querySelector('[data-block-kind="row"]')
        ?.closest('[data-block]')
        ?.getAttribute('data-block') ?? null,
  );

async function centerOf(sel: string, dx = 0.5, dy = 0.5) {
  await page.evaluate((s) => document.querySelector(s)?.scrollIntoView({ block: 'center' }), sel);
  await pause(150);
  return pointIn(sel, dx, dy);
}

/** A point in an element as it is now on screen (no scrolling). */
async function pointIn(sel: string, dx = 0.5, dy = 0.5) {
  const box = await page.evaluate((s) => {
    const r = document.querySelector(s)!.getBoundingClientRect();
    return { x: r.left, y: r.top, w: r.width, h: r.height };
  }, sel);
  return { x: box.x + box.w * dx, y: box.y + box.h * dy };
}

/** Opens the inspector on Insert (the header's Insert button toggles it). */
async function openInsert() {
  const open = await page.evaluate(() => document.querySelector('[data-insert]') !== null);
  if (!open) await click(page, 'Insert');
  // The inspector slides in: wait until the entry has a box and is the one under its centre.
  await waitFor(
    page,
    () => {
      const el = document.querySelector<HTMLElement>('[data-insert="row-row"]');
      if (!el) return false;
      el.scrollIntoView({ block: 'nearest' });
      const r = el.getBoundingClientRect();
      if (r.width < 1 || r.height < 1) return false;
      const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      return hit !== null && el.contains(hit);
    },
    undefined,
  );
}

/**
 * Presses on `from`, moves in small steps to the point `to` gives (read once `from` is scrolled
 * into view, so both are where they are on screen), waits, and lets go.
 */
async function drag(from: string, to: () => Promise<{ x: number; y: number }>) {
  const start = await centerOf(from);
  const end = await to();
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  try {
    const steps = 24;
    for (let i = 1; i <= steps; i++) {
      await page.mouse.move(
        start.x + ((end.x - start.x) * i) / steps,
        start.y + ((end.y - start.y) * i) / steps,
      );
      await pause(16);
    }
    // The card is lifted while it moves.
    await waitFor(page, () => document.querySelector('[data-lifted]') !== null, undefined);
    await pause(250);
  } finally {
    await page.mouse.up();
  }
  await pause(500);
}

test('a row made on the page takes two dragged items in the order the user sets', async () => {
  await openInsert();
  await page.click('[data-insert="row-row"]');
  await waitFor(page, () => document.querySelector('[data-block-kind="row"]') !== null, undefined);
  // A new row's title takes the focus.
  await waitFor(
    page,
    () => document.activeElement?.getAttribute('aria-label') === 'Row title',
    undefined,
  );
  await page.keyboard.type(ROW);
  await page.keyboard.press('Enter');
  await waitFor(
    page,
    (name) =>
      document.querySelector('[data-block-kind="row"]')?.getAttribute('aria-label') === name,
    ROW,
  );
  const row = (await firstRow())!;

  // Into the empty row, then onto its header (it goes last).
  await drag(cardSel(TRAM), () => pointIn(`[data-container="${row}"]`));
  await waitFor(
    page,
    (id) => document.querySelector(`[data-container="${id}"] [data-cell]`) !== null,
    row,
  );
  await drag(cardSel(TILES), () => pointIn('.page-row-header', 0.3, 0.5));
  await poll(
    () => titlesIn(row),
    (t) => t.length === 2,
  );
  expect(await titlesIn(row)).toEqual([TRAM, TILES]);
  expect(await titlesIn('rest')).not.toContain(TRAM);

  // Reorder: the tiles go before the tram.
  await drag(cardSel(TILES), () => pointIn(cardSel(TRAM), 0.15, 0.5));
  await poll(
    () => titlesIn(row),
    (t) => t[0] === TILES,
  );
  expect(await titlesIn(row)).toEqual([TILES, TRAM]);
});

test('a heading, a divider and a style are added from the inspector', async () => {
  await openInsert();
  await page.click('[data-insert="text-heading"]');
  await waitFor(
    page,
    () => document.querySelector('[data-block-kind="text"][data-style="heading"]') !== null,
    undefined,
  );
  await page.click('[data-insert="divider-wave"]');
  await waitFor(
    page,
    () => document.querySelector('[data-block-kind="divider"][data-style="wave"]') !== null,
    undefined,
  );
  // The style gallery (Stage B): Paper gives the page a sheet of its own colors.
  await click(page, 'Customize');
  await click(page, 'Paper', '[data-inspector] button');
  await waitFor(page, () => document.querySelector('.page-doc[data-colors]') !== null, undefined);
});

test('a reload keeps the row, its order, the blocks and the style', async () => {
  const row = (await firstRow())!;
  // The browser pushes soon after each change; the server has the places.
  await poll(
    () => stack.select('collection_places', { user_id: `eq.${seeded.user.id}` }),
    (rows) => rows.filter((r) => r.block_id === row).length === 2,
    30_000,
  );
  await page.reload();
  await waitFor(page, () => document.querySelector('[data-page]') !== null, undefined, 30_000);
  await waitFor(
    page,
    (name) =>
      document.querySelector('[data-block-kind="row"]')?.getAttribute('aria-label') === name,
    ROW,
    30_000,
  );
  expect(await titlesIn(row)).toEqual([TILES, TRAM]);
  const kinds = await page.evaluate(() =>
    [...document.querySelectorAll('[data-block]')].map((b) => b.getAttribute('data-kind')),
  );
  expect(kinds).toEqual(['row', 'text', 'divider']);
  expect(await page.evaluate(() => document.querySelector('.page-doc[data-colors]') !== null)).toBe(
    true,
  );
});

test("a second browser's move arrives", async () => {
  const row = (await firstRow())!;
  const other = new SimDevice(stack, 'Other browser', 'web');
  const account = await other.install.signInWithPassword(seeded.user.email, seeded.user.password);
  await account.sync();
  // The bookmark goes first in the row (a key below the ones the page wrote).
  await account.write('collection_places', placeId(seeded.ids.trip, seeded.ids.bookmark), {
    collection_id: seeded.ids.trip,
    item_id: seeded.ids.bookmark,
    block_id: row,
    sort_key: '0',
  });
  await account.sync();
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await poll(
    () => titlesIn(row),
    (t) => t[0] === MAP,
    30_000,
  );
  expect(await titlesIn(row)).toEqual([MAP, TILES, TRAM]);
});

test('undo reverses a move', async () => {
  const row = (await firstRow())!;
  await drag(cardSel(TRAM), () => pointIn('[data-container="rest"]', 0.5, 0.5));
  await poll(
    () => titlesIn('rest'),
    (t) => t.includes(TRAM),
  );
  expect(await titlesIn(row)).not.toContain(TRAM);
  await page.click('button[aria-label="Undo"]');
  await poll(
    () => titlesIn(row),
    (t) => t.includes(TRAM),
  );
  expect(await titlesIn(row)).toEqual([MAP, TILES, TRAM]);
  expect(await titlesIn('rest')).not.toContain(TRAM);
});
