// e2e:web_featured_links (WP-10.34, ADR-0018 §5): on Sink's page the tap's menu features it on
// Apartment; Apartment's page shows it among its own items with a "Sink" tag and no new
// membership; "Remove from page" takes the link away and the tap stays in Sink; featured again,
// the tap in Trash hides the link and Restore brings it back.
import { TestStack } from '@saver/extension/sync/testing/stack';
import type { Page } from 'puppeteer-core';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { click, poll, signIn, startWeb, waitFor, type WebHarness } from './harness';
import { seedTree, TAP } from './nested';
import { seedLibrary, type Seeded } from './seed';

const stack = new TestStack();
let seeded: Seeded;
let web: WebHarness | undefined;
let page: Page;
let ids: Record<string, string>;
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

beforeAll(async () => {
  seeded = await seedLibrary(stack, 'web-featured-links');
  ids = await seedTree(seeded);
  web = await startWeb();
  page = await web.open(`#/c/${ids.sink}`);
  await page.setViewport({ width: 1280, height: 1000 });
  await signIn(page, seeded.user);
  await waitFor(
    page,
    () => document.querySelector('[data-page] [data-item]') !== null,
    undefined,
    30_000,
  );
});

afterAll(async () => {
  await web?.close();
  if (seeded) await stack.deleteUser(seeded.user.id).catch(() => undefined);
});

const ownCard = `[data-container="rest"] [data-item][aria-label="${TAP}"]`;

async function menuOn(sel: string) {
  await page.evaluate((s) => document.querySelector(s)?.scrollIntoView({ block: 'center' }), sel);
  await pause(150);
  const box = await page.evaluate((s) => {
    const r = document.querySelector(s)!.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  }, sel);
  // Select the card with ⌘-click (a plain click opens a note), then open its menu.
  await page.keyboard.down('Meta');
  await page.mouse.click(box.x, box.y);
  await page.keyboard.up('Meta');
  await pause(150);
  await page.evaluate(
    (q, x, y) =>
      document.querySelector(q)!.dispatchEvent(
        new MouseEvent('contextmenu', {
          bubbles: true,
          cancelable: true,
          clientX: x,
          clientY: y,
          button: 2,
        }),
      ),
    sel,
    box.x,
    box.y,
  );
  await waitFor(page, () => document.querySelector('[role="menu"]') !== null, undefined);
}

/** The page `id` shows and its step's view transition (viewTransition.ts) has ended. */
const settledOn = (id: string) =>
  waitFor(
    page,
    (i) =>
      document.querySelector(`[data-page="${i}"]`) !== null &&
      !document.documentElement.dataset.pageShift,
    id,
    20_000,
  );

async function featureOnApartment() {
  await page.evaluate((id) => (location.hash = `#/c/${id}`), ids.sink);
  await settledOn(ids.sink);
  await waitFor(page, (s) => document.querySelector(s) !== null, ownCard, 20_000);
  await menuOn(ownCard);
  const trigger = await page.evaluate(() => {
    const el = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
      (e) => e.textContent?.trim() === 'Feature on',
    )!;
    const r = el.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  });
  await page.mouse.move(trigger.x, trigger.y);
  await page.mouse.move(trigger.x + 4, trigger.y);
  await click(page, 'Apartment', '[role="menuitem"]');
}

const linkCard = `[data-container="rest"] [data-item][aria-label="${TAP}"]`;
const openApartment = async () => {
  await page.evaluate((id) => (location.hash = `#/c/${id}`), ids.apt);
  await settledOn(ids.apt);
};
const linkShown = () => page.evaluate((s) => document.querySelector(s) !== null, linkCard);
const memberships = async (item: string) =>
  (await seeded.account.store.rows('item_collections'))
    .filter((m) => m.item_id === item && m.deleted_at == null)
    .map((m) => m.collection_id);

test('features the tap on Apartment: a link tagged "Sink", no membership', async () => {
  await featureOnApartment();
  await openApartment();
  await poll(linkShown, (v) => v);
  const tag = await page.evaluate(
    (s) => document.querySelector(`${s} [data-home-tag]`)?.textContent,
    linkCard,
  );
  expect(tag).toBe('Sink');
  await seeded.account.sync();
  expect(await memberships(ids.tap)).toEqual([ids.sink]);
});

test('Remove from page takes the link away and the tap stays in Sink', async () => {
  await menuOn(linkCard);
  await click(page, 'Remove from page', '[role="menuitem"]');
  await poll(linkShown, (v) => !v);
  await seeded.account.sync();
  expect(await memberships(ids.tap)).toEqual([ids.sink]);
  const trashed = await seeded.account.store.row('items', ids.tap);
  expect(trashed?.deleted_at ?? null).toBeNull();
});

test('Trash hides the link and Restore brings it back', async () => {
  await featureOnApartment();
  await openApartment();
  await poll(linkShown, (v) => v);
  await menuOn(linkCard);
  // The line also shows its key ("⌫").
  await page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')]
      .find((e) => e.textContent?.startsWith('Move to Trash'))!
      .click(),
  );
  await poll(linkShown, (v) => !v);
  await page.evaluate(() => (location.hash = '#/trash'));
  const trashed = `[data-item][aria-label="${TAP}"]`;
  await waitFor(page, (s) => document.querySelector(s) !== null, trashed, 20_000);
  await menuOn(trashed);
  await click(page, 'Restore', '[role="menuitem"]');
  await openApartment();
  await poll(linkShown, (v) => v);
});
