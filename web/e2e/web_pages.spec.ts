// e2e:web_pages (WP-10.9, WP-10.21): a click on a card opens it and Ctrl/⌘-click only selects it;
// "/" leaves an open item alone; All collections (the sidebar's last collection row) shows each
// collection as a pile that opens it, and the grid's keys do nothing there; the Random sort
// (Serendipity's old address) shuffles the library and shuffles again; the sidebar folds to a rail
// with its links and back.
import { TestStack } from '@saver/extension/sync/testing/stack';
import type { Page } from 'puppeteer-core';
import { afterAll, beforeAll, expect, test } from 'vitest';
import {
  card,
  click,
  findCard,
  hasText,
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
  seeded = await seedLibrary(stack, 'web-pages');
  web = await startWeb();
  page = await web.open('#/all');
  await signIn(page, seeded.user);
});

afterAll(async () => {
  await web?.close();
  if (seeded) await stack.deleteUser(seeded.user.id).catch(() => undefined);
});

/** Presses and releases the mouse on a card, as a real click does. */
async function press(title: string, modifier: { ctrlKey?: boolean; metaKey?: boolean } = {}) {
  await findCard(page, title);
  await page.evaluate(
    (sel, mod) => {
      const el = document.querySelector(sel)!.closest<HTMLElement>('[data-item]')!;
      el.scrollIntoView({ block: 'center' });
      const init = { bubbles: true, button: 0, ...mod };
      el.dispatchEvent(new MouseEvent('mousedown', init));
      el.dispatchEvent(new MouseEvent('mouseup', init));
      el.dispatchEvent(new MouseEvent('click', init));
    },
    card(title),
    modifier,
  );
}

test('a click opens an item; Ctrl-click selects it', async () => {
  await press('Brass reading lamp');
  await waitFor(page, (id) => location.hash.includes(`item=${id}`), seeded.ids.lamp);
  await page.keyboard.press('Escape');
  await waitFor(page, () => !location.hash.includes('item='), undefined);

  await press('Brass reading lamp', { ctrlKey: true });
  await waitFor(
    page,
    () => document.querySelector('[data-item][aria-selected="true"]') !== null,
    undefined,
  );
  expect(await page.evaluate(() => location.hash)).not.toContain('item=');
  await hasText(page, '1 of 11');
  await page.keyboard.press('Escape');
});

const pause = (ms: number) => page.evaluate((t) => new Promise((r) => setTimeout(r, t)), ms);

test('"/" leaves an open item alone, and Escape still closes it', async () => {
  await press('Brass reading lamp');
  await waitFor(page, (id) => location.hash.includes(`item=${id}`), seeded.ids.lamp);
  await page.keyboard.press('/');
  await pause(150);
  expect(await page.evaluate(() => document.activeElement?.hasAttribute('data-search'))).toBe(
    false,
  );
  await page.keyboard.press('Escape');
  await waitFor(page, () => !location.hash.includes('item='), undefined);
});

test('the grid keys do nothing on All collections', async () => {
  await click(page, 'All collections', 'nav a');
  await hasText(page, 'Lisbon trip');
  await page.keyboard.down('Control');
  await page.keyboard.press('a');
  await page.keyboard.up('Control');
  await page.keyboard.press('ArrowDown');
  await pause(300);
  expect(await page.evaluate(() => /\d+ of \d+/.test(document.body.innerText))).toBe(false);
});

test('All collections shows a pile per collection that opens it', async () => {
  await click(page, 'All collections', 'nav a');
  await hasText(page, 'Lisbon trip');
  await hasText(page, 'in Home');
  await page.evaluate((id) => {
    document.querySelector<HTMLElement>(`main a[href="#/c/${id}"]`)!.click();
  }, seeded.ids.trip);
  await waitFor(page, (id) => location.hash === `#/c/${id}`, seeded.ids.trip);
  await findCard(page, 'Tram 28 at dusk');
});

test('the Random sort shuffles the library, and shuffles again', async () => {
  const order = () =>
    page.evaluate(() =>
      [...document.querySelectorAll('[data-item]')].map((e) => e.getAttribute('data-item')).join(),
    );
  await page.evaluate(() => {
    location.hash = '#/all';
  });
  await waitFor(page, () => document.querySelectorAll('[data-item]').length > 3, undefined);
  const newest = await order();
  await page.evaluate(() => {
    location.hash = '#/serendipity';
  });
  await waitFor(
    page,
    (was) =>
      [...document.querySelectorAll('[data-item]')]
        .map((e) => e.getAttribute('data-item'))
        .join() !== was,
    newest,
  );
  // There is no Serendipity page or sidebar entry any more.
  expect(await page.evaluate(() => document.body.innerText.includes('Serendipity'))).toBe(false);
  // "Shuffle again" in the Display bar's Sort menu deals another order.
  await page.evaluate(() => {
    location.hash = '#/all';
  });
  await waitFor(
    page,
    (was) => {
      const now = [...document.querySelectorAll('[data-item]')]
        .map((e) => e.getAttribute('data-item'))
        .join();
      return now === was;
    },
    newest,
  );
  await page.evaluate(() => {
    const sort = document.querySelector<HTMLElement>(
      '[data-display-bar] button[aria-label="Sort"]',
    )!;
    sort.dispatchEvent(
      new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerType: 'mouse' }),
    );
  });
  await click(page, 'Random', '[role="menuitem"], [role="menuitemradio"]');
  await waitFor(
    page,
    (was) =>
      [...document.querySelectorAll('[data-item]')]
        .map((e) => e.getAttribute('data-item'))
        .join() !== was,
    newest,
  );
  const shuffled = await order();
  await page.evaluate(() => {
    const sort = document.querySelector<HTMLElement>(
      '[data-display-bar] button[aria-label="Sort"]',
    )!;
    sort.dispatchEvent(
      new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerType: 'mouse' }),
    );
  });
  await click(page, 'Shuffle again', '[role="menuitem"], [role="menuitemradio"]');
  await waitFor(
    page,
    (was) =>
      [...document.querySelectorAll('[data-item]')]
        .map((e) => e.getAttribute('data-item'))
        .join() !== was,
    shuffled,
  );
  // Back to Newest first for the tests after.
  await page.evaluate(() => {
    const sort = document.querySelector<HTMLElement>(
      '[data-display-bar] button[aria-label="Sort"]',
    )!;
    sort.dispatchEvent(
      new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerType: 'mouse' }),
    );
  });
  await click(page, 'Newest first', '[role="menuitem"], [role="menuitemradio"]');
});

test('the sidebar folds to a rail with its links, and back', async () => {
  await click(page, 'Fold the sidebar');
  await waitFor(
    page,
    () => document.querySelector('a[aria-label="All collections"]') !== null,
    undefined,
  );
  const links = await page.evaluate(() =>
    [...document.querySelectorAll('nav a[aria-label]')].map((a) => [
      a.getAttribute('aria-label'),
      a.getAttribute('href'),
    ]),
  );
  expect(links.slice(0, 5)).toEqual([
    ['Saver, go Home', '#/'],
    ['Home', '#/'],
    ['Auctions', '#/auctions'],
    ['All collections', '#/collections'],
    ['Trash', '#/trash'],
  ]);
  expect(links.map((l) => l[0])).toContain('Lisbon trip');
  expect(
    await page.evaluate(() => document.querySelector('nav button[aria-label="Search"]') !== null),
  ).toBe(true);
  await click(page, 'Unfold the sidebar');
  await waitFor(
    page,
    () => document.querySelector('button[aria-label="Fold the sidebar"]') !== null,
    undefined,
  );
});
