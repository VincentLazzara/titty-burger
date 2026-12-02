// e2e:web_home (WP-10.21, R-01 to R-11, R-50): after sign-in Home shows the collections strip
// with themed cards and the All collections card, then the items in no collection; Everything
// shows every item and is remembered after a reload; #/inbox, #/all, #/favorites and #/plan open
// their variants without changing the address; ⌘K searches from the sidebar with the results in
// the main area; the Saver logo goes Home; at 390 px nothing scrolls sideways.
import { TestStack } from '@saver/extension/sync/testing/stack';
import type { Page } from 'puppeteer-core';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { findCard, hasText, signIn, startWeb, waitFor, type WebHarness } from './harness';
import { seedLibrary, type Seeded } from './seed';

const stack = new TestStack();
let seeded: Seeded;
let web: WebHarness;
let page: Page;

beforeAll(async () => {
  seeded = await seedLibrary(stack, 'web-home');
  web = await startWeb();
  page = await web.open();
  await signIn(page, seeded.user);
});

afterAll(async () => {
  await web?.close();
  if (seeded) await stack.deleteUser(seeded.user.id).catch(() => undefined);
});

const cards = () => page.evaluate(() => document.querySelectorAll('[data-item]').length);
const waitCards = (n: number) =>
  waitFor(page, (count) => document.querySelectorAll('[data-item]').length === count, n);
const checked = () =>
  page.evaluate(
    () =>
      document.querySelector('[data-feed-bar] [role="radio"][aria-checked="true"]')?.textContent ??
      null,
  );
// The prints on a card without a cover end above its name (user feedback 2026-11-21: "fix cards
// so theyre not behind the text"): how far the lowest print runs into the name, at most 0.
const printsOverName = () =>
  page.evaluate(() =>
    Math.max(
      -Infinity,
      ...[...document.querySelectorAll('.home-card.is-theme')].flatMap((c) => {
        const foot = c.querySelector('.home-card-foot')!.getBoundingClientRect();
        return [...c.querySelectorAll('.home-card-print')].map(
          (p) => p.getBoundingClientRect().bottom - foot.top,
        );
      }),
    ),
  );
const go = (hash: string) =>
  page.evaluate((h) => {
    location.hash = h;
  }, hash);

test('opens on Home: the collections strip, then the items in no collection', async () => {
  await waitFor(page, () => document.querySelector('[data-home-strip]') !== null, undefined);
  expect(await page.evaluate(() => location.hash)).toMatch(/^(#\/?)?$/);
  expect(await page.evaluate(() => document.title)).toBe('Home · Saver');
  // One themed card per top-level collection (Kitchen is inside Home), then All collections,
  // wrapped in rows with no sideways scroll (2026-11-17).
  await waitFor(
    page,
    () => document.querySelectorAll('[data-collection-card]').length === 2,
    undefined,
  );
  expect(
    await page.evaluate(() => {
      const grid = document.querySelector<HTMLElement>('.home-strip-grid')!;
      return grid.scrollWidth <= grid.clientWidth;
    }),
  ).toBe(true);
  expect(
    await page.evaluate(() =>
      [...document.querySelectorAll('[data-collection-card]')].some((c) =>
        c.getAttribute('aria-label')?.startsWith('Kitchen'),
      ),
    ),
  ).toBe(false);
  const accents = await page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>('[data-collection-card]')].map((c) =>
      c.style.getPropertyValue('--card-accent'),
    ),
  );
  expect(accents.every((a) => /^#|rgb/.test(a))).toBe(true);
  expect(
    await page.evaluate(() => document.querySelector('[data-all-collections-card]') !== null),
  ).toBe(true);
  // The feed: "Not in a collection" (the Inbox's six items). No pins on Home (WP-10.37).
  expect(await checked()).toMatch(/^Not in a collection\s*6$/);
  expect(await page.evaluate(() => document.querySelector('[data-pins]'))).toBeNull();
  await findCard(page, 'Packing list');
  await waitFor(page, () => document.querySelector('.home-card-print') !== null, undefined);
  expect(await printsOverName()).toBeLessThanOrEqual(0);
});

test('Everything shows every item and is remembered after a reload', async () => {
  await page.evaluate(() => {
    [...document.querySelectorAll<HTMLElement>('[data-feed-bar] [role="radio"]')]
      .find((r) => r.textContent?.startsWith('Everything'))!
      .click();
  });
  await waitFor(
    page,
    () =>
      /^Everything\s*11$/.test(
        document.querySelector('[data-feed-bar] [role="radio"][aria-checked="true"]')
          ?.textContent ?? '',
      ),
    undefined,
  );
  // An item in a collection is in the feed now.
  await findCard(page, 'Tram 28 at dusk');
  await page.reload();
  await waitFor(page, () => document.querySelector('[data-feed-bar]') !== null, undefined, 30_000);
  await waitFor(
    page,
    () =>
      document
        .querySelector('[data-feed-bar] [role="radio"][aria-checked="true"]')
        ?.textContent?.startsWith('Everything') ?? false,
    undefined,
    30_000,
  );
  await findCard(page, 'Tram 28 at dusk');
});

test('the old addresses open their Home and Auctions variants', async () => {
  // The stored set is Everything now; #/inbox still shows the items in no collection.
  await go('#/inbox');
  await waitFor(
    page,
    () =>
      /^Not in a collection/.test(
        document.querySelector('[data-feed-bar] [role="radio"][aria-checked="true"]')
          ?.textContent ?? '',
      ),
    undefined,
  );
  expect(await page.evaluate(() => location.hash)).toBe('#/inbox');
  await go('#/all');
  await waitFor(
    page,
    () =>
      /^Everything/.test(
        document.querySelector('[data-feed-bar] [role="radio"][aria-checked="true"]')
          ?.textContent ?? '',
      ),
    undefined,
  );
  await findCard(page, 'Tram 28 at dusk');
  await go('#/favorites');
  await waitCards(1);
  expect(
    await page.evaluate(
      () => document.querySelector('[data-feed-bar] button[aria-pressed="true"]')?.textContent,
    ),
  ).toContain('Favorites');
  await go('#/plan');
  await hasText(page, 'Auctions');
  expect(await page.evaluate(() => location.hash)).toBe('#/plan');
  expect(await page.evaluate(() => document.title)).toBe('Auctions · Saver');
  // None of them changed the stored set.
  await go('#/');
  await waitFor(page, () => document.querySelector('[data-feed-bar]') !== null, undefined);
  expect(await checked()).toMatch(/^Everything/);
});

test('⌘K searches from the sidebar, with the results in the main area', async () => {
  await go('#/');
  await waitFor(page, () => document.querySelector('[data-feed-bar]') !== null, undefined);
  await page.keyboard.down('Control');
  await page.keyboard.press('k');
  await page.keyboard.up('Control');
  await waitFor(
    page,
    () => document.activeElement?.hasAttribute('data-search') ?? false,
    undefined,
  );
  await page.keyboard.type('azulejo');
  await waitFor(page, () => document.querySelector('[data-search-results]') !== null, undefined);
  await hasText(page, 'Results for “azulejo”');
  await waitCards(1);
  expect(await page.evaluate(() => document.title)).toBe('Search · Saver');
  // Escape clears the typing and Home comes back.
  await page.keyboard.press('Escape');
  await waitFor(page, () => document.querySelector('[data-home-strip]') !== null, undefined);
});

test('the Saver logo goes Home', async () => {
  await go(`#/c/${seeded.ids.trip}`);
  await waitFor(page, (id) => location.hash === `#/c/${id}`, seeded.ids.trip);
  await page.evaluate(() =>
    document.querySelector<HTMLElement>('nav a[aria-label="Saver, go Home"]')!.click(),
  );
  await waitFor(page, () => location.hash === '#/', undefined);
  await waitFor(page, () => document.querySelector('[data-home-strip]') !== null, undefined);
});

test('nothing scrolls sideways at 390 px', async () => {
  await page.setViewport({ width: 390, height: 844 });
  await waitFor(page, () => window.innerWidth <= 400, undefined);
  await waitFor(page, () => document.querySelector('[data-home-strip]') !== null, undefined);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(
    true,
  );
  expect(await cards()).toBeGreaterThan(0);
  expect(await printsOverName()).toBeLessThanOrEqual(0);
  // Put the stored set back for any spec that runs after.
  await page.evaluate(() => {
    [...document.querySelectorAll<HTMLElement>('[data-feed-bar] [role="radio"]')]
      .find((r) => r.textContent?.startsWith('Not in a collection'))!
      .click();
  });
});
