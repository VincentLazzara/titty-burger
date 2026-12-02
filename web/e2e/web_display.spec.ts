// e2e:web_display (WP-10.23, R-13 to R-17, R-24; 07 §4.4): the Display bar at the foot of a
// library view opens the Layout panel; its tiles switch the view between Grid, Masonry,
// Justified, List and Film, with light date stamps where they belong; + and − size the cards
// while the grid has the focus; the view keeps its own settings until "Use everywhere" makes
// them the default; the settings survive a reload.
import { TestStack } from '@saver/extension/sync/testing/stack';
import type { Page } from 'puppeteer-core';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { click, signIn, startWeb, waitFor, type WebHarness } from './harness';
import { seedLibrary, type Seeded } from './seed';

const stack = new TestStack();
let seeded: Seeded;
let web: WebHarness;
let page: Page;

beforeAll(async () => {
  seeded = await seedLibrary(stack, 'web-display');
  web = await startWeb();
  page = await web.open('#/type/images');
  await signIn(page, seeded.user);
});

afterAll(async () => {
  await web?.close();
  if (seeded) await stack.deleteUser(seeded.user.id).catch(() => undefined);
});

const layoutIs = (layout: string) =>
  waitFor(
    page,
    (l) => document.querySelector(`[data-library-layout="${l}"] [data-item]`) !== null,
    layout,
    30_000,
  );

const openPanel = async () => {
  await click(page, 'Layout', '[data-display-bar] button');
  await waitFor(page, () => document.querySelector('[data-display-panel]') !== null, undefined);
};

const pickTile = async (layout: string) => {
  await page.evaluate((l) => {
    document.querySelector<HTMLElement>(`[data-layout-tile="${l}"]`)!.click();
  }, layout);
  await layoutIs(layout);
  // The cards morph to their new places over --dur-slow; measure them where they land.
  await new Promise((resolve) => setTimeout(resolve, 800));
};

const stampTexts = () =>
  page.evaluate(() =>
    [...document.querySelectorAll('[data-stamp], .list-group')].map((e) =>
      (e.textContent ?? '').trim().toLowerCase(),
    ),
  );

test('switches layouts from the Display panel, with date stamps where they belong', async () => {
  await waitFor(page, () => document.querySelector('[data-display-bar]') !== null, undefined);
  // A new view shows the default: Masonry, its first group stamped "Today" in a placed cell.
  await layoutIs('masonry');
  await waitFor(page, () => document.querySelector('[data-stamp="cell"]') !== null, undefined);
  expect(await stampTexts()).toContain('today');

  await openPanel();
  // The view has no settings of its own yet.
  expect(await page.evaluate(() => document.body.innerText.includes('Use everywhere'))).toBe(false);
  const tiles = await page.evaluate(() =>
    [...document.querySelectorAll('[role="radiogroup"] [data-layout-tile]')].map((e) => [
      e.getAttribute('data-layout-tile'),
      e.getAttribute('aria-checked'),
    ]),
  );
  expect(tiles).toEqual([
    ['grid', 'false'],
    ['masonry', 'true'],
    ['justified', 'false'],
    ['list', 'false'],
    ['film', 'false'],
  ]);

  // Justified: rows of one height that fill the width, the stamp in the margin above its row.
  await pickTile('justified');
  await waitFor(page, () => document.querySelector('[data-stamp="margin"]') !== null, undefined);
  const rows = await page.evaluate(() => {
    const grid = document.querySelector<HTMLElement>('[data-library-layout] .placed-grid')!;
    const left = grid.getBoundingClientRect().left;
    const byTop = new Map<number, { h: number[]; right: number }>();
    for (const el of grid.querySelectorAll<HTMLElement>('[data-cell]')) {
      const r = el.getBoundingClientRect();
      const top = Math.round(r.top);
      const row = byTop.get(top) ?? { h: [], right: 0 };
      row.h.push(Math.round(r.height));
      row.right = Math.max(row.right, r.right - left);
      byTop.set(top, row);
    }
    return { width: grid.clientWidth, rows: [...byTop.values()] };
  });
  for (const row of rows.rows) expect(new Set(row.h).size).toBe(1);
  // Every row but the last fills the width within a pixel.
  for (const row of rows.rows.slice(0, -1))
    expect(Math.abs(row.right - rows.width)).toBeLessThan(1.5);

  // Grid: cells in even columns, all of one width.
  await pickTile('grid');
  const widths = await page.evaluate(() =>
    [
      ...document.querySelectorAll<HTMLElement>('[data-library-layout] .placed-grid [data-item]'),
    ].map((e) => Math.round(e.getBoundingClientRect().width)),
  );
  expect(widths.length).toBeGreaterThan(0);
  expect(new Set(widths).size).toBe(1);

  // List: 28 px group headers; Film: no stamps.
  await pickTile('list');
  await waitFor(page, () => document.querySelector('[data-view="list"]') !== null, undefined);
  expect(await stampTexts()).toContain('today');
  await pickTile('film');
  await waitFor(page, () => document.querySelector('[data-view="film"]') !== null, undefined);
  expect(await page.evaluate(() => document.querySelectorAll('[data-stamp]').length)).toBe(0);

  // Esc closes the panel and gives the focus back to the Layout button.
  await page.keyboard.press('Escape');
  await waitFor(page, () => document.querySelector('[data-display-panel]') === null, undefined);
  await waitFor(
    page,
    () => document.activeElement?.getAttribute('aria-label') === 'Layout',
    undefined,
  );
});

test('sizes cards with + and −, keeps them per view, and "Use everywhere" makes them the default', async () => {
  await openPanel();
  await pickTile('masonry');
  await page.keyboard.press('Escape');
  await waitFor(page, () => document.querySelector('[data-display-panel]') === null, undefined);

  const size = () =>
    page.evaluate(() =>
      Number(document.querySelector<HTMLElement>('[data-library-layout]')?.dataset.size),
    );
  const before = await size();
  expect(before).toBeGreaterThanOrEqual(140);
  // + while the grid has the focus: ×1.08, at once.
  await page.evaluate(() => {
    document
      .querySelector('[data-library-layout] [role="listbox"]')!
      .dispatchEvent(new KeyboardEvent('keydown', { key: '+', bubbles: true }));
  });
  const bigger = Math.round(before * 1.08);
  await waitFor(
    page,
    (n) => document.querySelector<HTMLElement>('[data-library-layout]')?.dataset.size === String(n),
    bigger,
  );

  // Once the gesture rests the view stores it: a reload keeps it.
  await new Promise((resolve) => setTimeout(resolve, 900));
  await page.reload();
  await layoutIs('masonry');
  await waitFor(
    page,
    (n) => document.querySelector<HTMLElement>('[data-library-layout]')?.dataset.size === String(n),
    bigger,
    30_000,
  );

  // Another view still shows the default.
  await page.evaluate(() => (location.hash = '#/tag/brass'));
  await layoutIs('masonry');
  expect(await size()).toBe(before);

  // Back on Images, Justified, then "Use everywhere": the tag view takes it too.
  await page.evaluate(() => (location.hash = '#/type/images'));
  await layoutIs('masonry');
  await openPanel();
  await pickTile('justified');
  await click(page, 'Use everywhere', '[data-display-panel] button');
  await waitFor(
    page,
    () =>
      ![...document.querySelectorAll('[data-display-panel] button')].some(
        (b) => b.textContent?.trim() === 'Use everywhere',
      ),
    undefined,
  );
  await page.keyboard.press('Escape');
  await page.evaluate(() => (location.hash = '#/tag/brass'));
  await layoutIs('justified');
});

test('sorts at random from the panel and shuffles again', async () => {
  await page.evaluate(() => (location.hash = '#/type/images'));
  await layoutIs('justified');
  await openPanel();
  await page.evaluate(() =>
    document.querySelector<HTMLElement>('[data-display-panel] [data-sort="random"]')!.click(),
  );
  await waitFor(
    page,
    () =>
      document
        .querySelector('[data-display-panel] [data-sort="random"]')
        ?.getAttribute('aria-checked') === 'true',
    undefined,
  );
  // Random has no date stamps.
  await waitFor(page, () => document.querySelector('[data-stamp]') === null, undefined);
  await click(page, 'Shuffle again', '[data-display-panel] button');
  await page.keyboard.press('Escape');
});
