// e2e:save_item (WP-2.14, SHOP-01, SHOP-03, TEST-06): page "Save item" on the recorded generic
// fixture auction_missing_end_time (served at its own address by request interception). The item
// saves at once as an auction with the values the page gave; the HUD shows "Unknown" for the end
// time, nothing invented; a correction in the HUD is stored as user_overrides.ends_at and the
// observed end time stays empty.
import { readFileSync } from 'node:fs';
import type { Page } from 'puppeteer-core';
import { afterAll, afterEach, beforeAll, expect, test } from 'vitest';
import { TestStack, type ScenarioUser } from '../src/sync/testing/stack';
import { extensionLog, poll, settledHud, signIn } from './acquire_helpers';
import { clickContextMenuItem } from './context_menu';
import { startHarness, waitFor, type Harness } from './harness';

type Row = Record<string, unknown>;

const FIXTURE = new URL(
  '../src/adapters/fixtures/generic/auction_missing_end_time/',
  import.meta.url,
);
const LOT_URL = 'https://auctions.riverbend.example/lot/5512';
const IMAGE_URL = 'https://auctions.riverbend.example/media/5512-a.jpg';
const PNG = readFileSync(new URL('./fixtures/pages/menus/lamp.png', import.meta.url));

const stack = new TestStack();
let user: ScenarioUser;
let harness: Harness;
let failed = false;

beforeAll(async () => {
  user = await stack.createUser('save-item');
  harness = await startHarness();
  await signIn(harness, user.email, user.password);
});

afterEach((context) => {
  if (context.task.result?.state === 'fail') failed = true;
});

afterAll(async () => {
  if (failed && harness) console.log(await extensionLog(harness).catch(String));
  await harness?.close();
  if (user) await stack.deleteUser(user.id).catch(() => undefined);
});

const select = (table: string, filter: Record<string, string>) =>
  stack.select(table, { user_id: `eq.${user.id}`, ...filter }) as Promise<Row[]>;

/** The lot page and its image from the fixture, at the recorded address; no network access. */
async function lotPage(): Promise<Page> {
  const page = await harness.browser.newPage();
  const html = readFileSync(new URL('page.html', FIXTURE), 'utf8');
  await page.setRequestInterception(true);
  page.on('request', (request) => {
    const url = request.url();
    if (url === LOT_URL) {
      void request.respond({ status: 200, contentType: 'text/html; charset=utf-8', body: html });
    } else if (url === IMAGE_URL) {
      void request.respond({ status: 200, contentType: 'image/jpeg', body: PNG });
    } else if (url.startsWith('https://auctions.riverbend.example/')) {
      void request.respond({ status: 404, body: '' });
    } else {
      void request.continue();
    }
  });
  await page.goto(LOT_URL);
  return page;
}

/** The text and state of one listing value in the newest HUD card. */
function hudField(page: Page, key: string) {
  return page.evaluate((k) => {
    const cards = document.getElementById('saver-hud-host')?.shadowRoot?.querySelectorAll('.card');
    const row = cards?.[cards.length - 1]?.querySelector<HTMLElement>(`[data-field="${k}"]`);
    if (!row) return null;
    return {
      value: row.querySelector('.value')?.textContent ?? null,
      unknown: row.dataset.unknown,
      edited: row.dataset.edited,
    };
  }, key);
}

async function clickInHud(page: Page, selector: string): Promise<void> {
  const at = await page.evaluate((sel) => {
    const cards = document.getElementById('saver-hud-host')?.shadowRoot?.querySelectorAll('.card');
    const el = cards?.[cards.length - 1]?.querySelector<HTMLElement>(sel);
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  }, selector);
  if (!at) throw new Error(`the HUD has no ${selector}`);
  await page.mouse.click(at.x, at.y);
}

test('an auction missing its end time saves with Unknown and takes a correction as an override', async () => {
  const page = await lotPage();
  const at = await page.evaluate(() => {
    const r = document.querySelector('main p:last-of-type')!.getBoundingClientRect();
    return { x: r.left + 20, y: r.top + r.height / 2 };
  });
  await clickContextMenuItem(harness.browser, page, harness.extensionId, 'save-item', at);

  const card = await settledHud(page);
  expect(card).toMatchObject({ phase: 'saved', title: 'Item saved', detail: 'In Inbox' });
  expect(await hudField(page, 'ends_at')).toEqual({
    value: 'Unknown',
    unknown: 'true',
    edited: 'false',
  });
  expect(await hudField(page, 'lot_number')).toMatchObject({ value: '5512', unknown: 'false' });
  expect((await hudField(page, 'current_bid'))?.value).toBe('35 (currency unknown)');

  // The correction, while the card is open (a saved card hides after 8 s).
  await clickInHud(page, 'button[data-action="edit-field"][data-field="ends_at"]');
  await waitFor(
    page,
    () => {
      const cards = document
        .getElementById('saver-hud-host')
        ?.shadowRoot?.querySelectorAll('.card');
      return !!cards?.[cards.length - 1]?.querySelector('[data-role="field-input"]');
    },
    undefined,
  );
  const expected = await page.evaluate(() => {
    const cards = document.getElementById('saver-hud-host')!.shadowRoot!.querySelectorAll('.card');
    const input = cards[cards.length - 1].querySelector<HTMLInputElement>(
      '[data-role="field-input"]',
    )!;
    input.value = '2026-10-20T19:00';
    return new Date('2026-10-20T19:00').toISOString();
  });
  await clickInHud(page, 'button[data-action="save-field"]');
  await poll(
    () => hudField(page, 'ends_at'),
    (f) => f?.edited === 'true',
  );
  expect((await hudField(page, 'ends_at'))?.unknown).toBe('false');

  // The item and its rows, as the page gave them: nothing invented.
  const [item] = await poll(
    () => select('items', { id: `eq.${card.item}` }),
    (rows) => rows.length === 1,
  );
  expect(item).toMatchObject({
    type: 'auction',
    title: 'Cast Iron Skillet Set (3 pieces)',
    source_url: LOT_URL,
    source_title: 'Lot 5512 · Cast Iron Skillet Set — Riverbend Auctions',
    source_domain: 'auctions.riverbend.example',
  });
  const [auction] = await poll(
    () => select('auction_details', { id: `eq.${card.item}` }),
    (rows) => rows.length === 1,
  );
  expect(auction).toMatchObject({
    lot_number: '5512',
    pickup_location: 'Riverbend warehouse, Dock 2',
    observed_current_bid: 35,
    observed_bid_count: 4,
    observed_status: 'open',
    observed_by: 'capture',
    observed_ends_at: null,
    observed_starts_at: null,
    observed_starting_bid: null,
    house: null,
    currency: null,
  });
  const [product] = await poll(
    () => select('product_details', { id: `eq.${card.item}` }),
    (rows) => Array.isArray(rows[0]?.gallery),
  );
  expect(product).toMatchObject({ site: 'generic', shop: 'Riverbend Auctions', price: null });
  // The cover is the page's image, read from the page (route 1).
  const [cover] = await select('assets', { item_id: `eq.${card.item}`, role: 'eq.original' });
  expect(cover).toMatchObject({
    acquisition: 'page_local',
    source_image_url: IMAGE_URL,
    mime: 'image/png',
  });
  expect(product.gallery).toEqual([cover.id]);

  const [corrected] = await poll(
    () => select('auction_details', { id: `eq.${card.item}` }),
    (rows) => (rows[0]?.user_overrides as Row | null)?.ends_at !== undefined,
  );
  expect(corrected.user_overrides).toEqual({ ends_at: expected });
  expect(corrected.observed_ends_at).toBeNull();
  await page.close();
});
