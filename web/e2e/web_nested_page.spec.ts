// e2e:web_nested_page (WP-10.33, ADR-0018 §3, §4): Apartment's page shows its children's cards
// and, under its own items, a Bathroom section with the towels and Sink's tap (tagged "Sink") and
// a Bedroom section; turning "Show items from subcollections" off hides the sections; Bathroom's
// own page is unchanged (its towels, and Sink's tap in a Sink section). Dragging a card onto a
// subcollection's card moves it there (2026-11-17), and the page has no "New row" zone.
import { TestStack } from '@saver/extension/sync/testing/stack';
import type { Page } from 'puppeteer-core';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { click, poll, signIn, startWeb, waitFor, type WebHarness } from './harness';
import { BASKET, SHADE, seedTree, TAP, TOWELS } from './nested';
import { seedLibrary, type Seeded } from './seed';

const stack = new TestStack();
let seeded: Seeded;
let web: WebHarness | undefined;
let page: Page;
let ids: Record<string, string>;

beforeAll(async () => {
  seeded = await seedLibrary(stack, 'web-nested-page');
  ids = await seedTree(seeded);
  web = await startWeb();
  page = await web.open(`#/c/${ids.apt}`);
  await page.setViewport({ width: 1280, height: 1000 });
  await signIn(page, seeded.user);
  await waitFor(page, () => document.querySelector('[data-read-down]') !== null, undefined, 30_000);
});

afterAll(async () => {
  await web?.close();
  if (seeded) await stack.deleteUser(seeded.user.id).catch(() => undefined);
});

/** Each read-down section's child id and its cards' titles. */
const sections = () =>
  page.evaluate(() =>
    [...document.querySelectorAll('[data-read-down-section]')].map((s) => [
      s.getAttribute('data-read-down-section'),
      [...s.querySelectorAll('[data-item]')].map((e) => e.getAttribute('aria-label')),
    ]),
  );
const restTitles = () =>
  page.evaluate(() =>
    [...document.querySelectorAll('[data-container="rest"] [data-item]')].map((e) =>
      e.getAttribute('aria-label'),
    ),
  );

test('shows the children’s cards and each child’s items under its name', async () => {
  const cards = await page.evaluate(() =>
    [...document.querySelectorAll('[data-children-strip] [data-collection-card]')].map((e) =>
      e.getAttribute('data-collection-card'),
    ),
  );
  expect(cards).toEqual([ids.bath, ids.bed]);
  await poll(sections, (s) => s.length === 2 && (s[0][1] as string[]).length === 2);
  const [bath, bed] = await sections();
  expect(bath[0]).toBe(ids.bath);
  expect(new Set(bath[1] as string[])).toEqual(new Set([TOWELS, TAP]));
  expect(bed).toEqual([ids.bed, [SHADE]]);
  expect(await restTitles()).toEqual([BASKET]);
  const tag = await page.evaluate(
    (title) =>
      document.querySelector(
        `[data-read-down-section] [data-item][aria-label="${title}"] [data-home-tag]`,
      )?.textContent,
    TAP,
  );
  expect(tag).toBe('Sink');
});

test('turning read-down off hides the sections', async () => {
  await click(page, 'Customize');
  await waitFor(page, () => document.querySelector('[data-read-down-switch]') !== null, undefined);
  await page.evaluate(() =>
    document.querySelector<HTMLElement>('[data-read-down-switch] [role="switch"]')!.click(),
  );
  await poll(sections, (s) => s.length === 0);
  expect(await restTitles()).toEqual([BASKET]);
  await page.evaluate(() =>
    document.querySelector<HTMLElement>('[data-read-down-switch] [role="switch"]')!.click(),
  );
  await poll(sections, (s) => s.length === 2);
});

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** A point in an element as it is now on screen. */
async function pointIn(sel: string, dx = 0.5, dy = 0.5) {
  const box = await page.evaluate((s) => {
    const r = document.querySelector(s)!.getBoundingClientRect();
    return { x: r.left, y: r.top, w: r.width, h: r.height };
  }, sel);
  return { x: box.x + box.w * dx, y: box.y + box.h * dy };
}

test('a card dragged onto a subcollection’s card moves into it', async () => {
  expect(await page.evaluate(() => document.querySelector('.page-newrow'))).toBeNull();
  await page.setViewport({ width: 1280, height: 1600 });
  await page.evaluate(() => window.scrollTo(0, 0));
  await pause(300);
  const from = `[data-container="rest"] [data-item][aria-label="${BASKET}"]`;
  const to = `[data-children-strip] [data-collection-card="${ids.bed}"]`;
  const start = await pointIn(from);
  const end = await pointIn(to);
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  try {
    for (let i = 1; i <= 24; i++) {
      await page.mouse.move(
        start.x + ((end.x - start.x) * i) / 24,
        start.y + ((end.y - start.y) * i) / 24,
      );
      await pause(16);
    }
    await waitFor(page, () => document.querySelector('[data-lifted]') !== null, undefined);
    // The card under the pointer says what a drop does.
    await waitFor(
      page,
      (sel) => document.querySelector(sel)?.hasAttribute('data-drop-over') ?? false,
      to,
    );
    await pause(200);
  } finally {
    await page.mouse.up();
  }
  // Out of Apartment's own items, into Bedroom's section.
  await poll(restTitles, (r) => !r.includes(BASKET));
  await poll(sections, (s) =>
    s.some(([id, titles]) => id === ids.bed && (titles as string[]).includes(BASKET)),
  );
  await page.setViewport({ width: 1280, height: 1000 });
});

test('Bathroom’s own page is unchanged', async () => {
  await page.evaluate((id) => (location.hash = `#/c/${id}`), ids.bath);
  await poll(restTitles, (r) => r.length === 1 && r[0] === TOWELS);
  await poll(sections, (s) => s.length === 1 && s[0][0] === ids.sink);
  expect((await sections())[0][1]).toEqual([TAP]);
});
