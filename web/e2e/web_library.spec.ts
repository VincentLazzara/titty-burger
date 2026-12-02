// e2e:web_library (WP-10.4, WP-10.21): a library saved on a Mac shows in the browser with the same
// counts (Home's set control, the type and collection rows), images load through the display cache
// under the CSP, the overlay pages through the grid, and the sidebar's search narrows it.
import { TestStack } from '@saver/extension/sync/testing/stack';
import type { Page } from 'puppeteer-core';
import { afterAll, beforeAll, expect, test } from 'vitest';
import {
  card,
  findCard,
  hasText,
  openCard,
  signIn,
  startWeb,
  waitFor,
  type WebHarness,
} from './harness';
import { seedLibrary, type Seeded } from './seed';

const stack = new TestStack();
let seeded: Seeded;
let web: WebHarness;
let page: Page;

beforeAll(async () => {
  seeded = await seedLibrary(stack, 'web-library');
  web = await startWeb();
  page = await web.open('#/all');
  await signIn(page, seeded.user);
});

afterAll(async () => {
  await web?.close();
  if (seeded) await stack.deleteUser(seeded.user.id).catch(() => undefined);
});

/** A count on Home's set control: "Not in a collection" or "Everything". */
const setCount = (label: string) =>
  page.evaluate((s) => {
    const radio = [...document.querySelectorAll('[data-feed-bar] [role="radio"]')].find((r) =>
      r.textContent?.startsWith(s),
    );
    return radio ? Number(/(\d+)$/.exec(radio.textContent ?? '')?.[1] ?? NaN) : null;
  }, label);

const count = (label: string) =>
  page.evaluate((s) => {
    const link = [...document.querySelectorAll('nav a')].find(
      (a) => a.textContent?.replace(/\d+$/, '').trim() === s,
    );
    return link ? Number(/(\d+)$/.exec(link.textContent ?? '')?.[1] ?? NaN) : null;
  }, label);

test('shows the Mac’s library with its counts', async () => {
  await findCard(page, 'Brass reading lamp');
  expect(await setCount('Everything')).toBe(11);
  expect(await setCount('Not in a collection')).toBe(6);
  expect(await count('Images')).toBe(6);
  expect(await count('Lisbon trip')).toBe(3);
  expect(await count('Trash')).toBe(1);
});

test('loads images through the display cache', async () => {
  await waitFor(
    page,
    () =>
      [...document.querySelectorAll<HTMLImageElement>('img[src^="blob:"]')].some(
        (img) => img.complete && img.naturalWidth > 0,
      ),
    undefined,
    30_000,
  );
});

test('pages through the grid in the overlay', async () => {
  await openCard(page, 'Brass reading lamp');
  expect(await page.evaluate(() => location.hash)).toContain(`item=${seeded.ids.lamp}`);
  await hasText(page, 'Mac (Studio Mac)');
  // The lamp was saved first, so it is last: back one item, then forward again.
  await page.keyboard.press('ArrowLeft');
  await waitFor(page, (id) => !location.hash.includes(id), seeded.ids.lamp);
  await page.keyboard.press('ArrowRight');
  await waitFor(page, (id) => location.hash.includes(id), seeded.ids.lamp);
  await page.keyboard.press('Escape');
  await waitFor(page, () => !location.hash.includes('item='), undefined);
});

test('shows the one favorite at the old Favorites address', async () => {
  await page.evaluate(() => {
    location.hash = '#/favorites';
  });
  await waitFor(page, () => document.querySelectorAll('[data-item]').length === 1, undefined);
});

test('narrows the grid with the sidebar search', async () => {
  await page.click('nav input[placeholder^="Search"]');
  await page.type('nav input[placeholder^="Search"]', 'azulejo');
  await waitFor(page, () => document.querySelectorAll('[data-item]').length === 1, undefined);
  await waitFor(page, (sel) => document.querySelector(sel) !== null, card('Azulejo tiles, Alfama'));
});
