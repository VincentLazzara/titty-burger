// e2e:web_read_later (WP-10.55; the user, 2026-11-13: "read later and mark as read", "reader view").
// Read later (beside Home and Auctions, with a count) lists the unread reading items; its Read side
// lists the ones marked read. The open
// article reads under its header with Read and Page; Mark as read in its dock takes it off the
// list, and the library shows it read. The grid's context menu marks one read and its toast's
// Undo brings it back. A saved page offers "Make readable": its reading_content row is written,
// it says while the copy is made, and it joins Read later. With the reader switch off a page
// offers no Make readable.
import { uuid7 } from '@saver/extension/sync/hlc';
import { TestStack } from '@saver/extension/sync/testing/stack';
import type { Page } from 'puppeteer-core';
import { afterAll, beforeAll, expect, test } from 'vitest';
import {
  card,
  click,
  findCard,
  openCard,
  poll,
  press,
  signIn,
  startWeb,
  waitFor,
  type WebHarness,
} from './harness';
import { seedLibrary, type Seeded } from './seed';

const stack = new TestStack();
let seeded: Seeded;
let web: WebHarness | undefined;
let page: Page;

const ARTICLE = 'How to light a small room';
const SECOND = 'Notes on north light';
const PLAIN = 'A plain saved page';
const plainId = uuid7();

beforeAll(async () => {
  seeded = await seedLibrary(stack, 'web-read-later');
  const { account } = seeded;
  const checked = new Date().toISOString();
  await account.write('items', uuid7(), {
    type: 'article',
    title: SECOND,
    source_url: 'https://interiors.example.org/north',
    source_domain: 'interiors.example.org',
    preview_checked_at: checked,
  });
  await account.write('items', plainId, {
    type: 'bookmark',
    title: PLAIN,
    source_url: 'https://plain.example.org/page',
    source_domain: 'plain.example.org',
    preview_checked_at: checked,
  });
  await account.sync();
  web = await startWeb();
  page = await web.open('#/later');
  await signIn(page, seeded.user);
});

afterAll(async () => {
  await web?.close();
  if (seeded) await stack.deleteUser(seeded.user.id).catch(() => undefined);
});

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** The sidebar's Read later count. */
const laterCount = () =>
  page.evaluate(
    () =>
      document.querySelector('[data-place="later"] a')?.textContent?.match(/(\d+)\s*$/)?.[1] ??
      null,
  );

const shown = (title: string) =>
  page.evaluate((s) => document.querySelector(s) !== null, card(title));

async function menuOn(title: string) {
  const sel = `[data-item][aria-label="${title}"]`;
  await findCard(page, title);
  await page.evaluate((s) => document.querySelector(s)?.scrollIntoView({ block: 'center' }), sel);
  await pause(150);
  const box = await page.evaluate((s) => {
    const r = document.querySelector(s)!.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  }, sel);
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

test('Read later lists the unread articles, with a count beside Home and Auctions', async () => {
  await waitFor(
    page,
    () => document.querySelector('[data-place="later"]') !== null,
    undefined,
    30_000,
  );
  await findCard(page, ARTICLE);
  await findCard(page, SECOND);
  expect(await shown(PLAIN)).toBe(false);
  expect(await laterCount()).toBe('2');
  expect(await page.evaluate(() => document.title)).toBe('Read later · Saver');
  expect(
    await page.evaluate(() => document.querySelector('[data-later-note]')?.textContent ?? ''),
  ).toContain('have not marked read');
});

test('the open article reads under its header; Mark as read takes it off the list', async () => {
  await openCard(page, ARTICLE);
  await waitFor(
    page,
    () => document.querySelector('iframe[data-reader-frame]') !== null,
    undefined,
    30_000,
  );
  const doc = await page.evaluate(
    () => document.querySelector<HTMLIFrameElement>('iframe[data-reader-frame]')!.srcdoc,
  );
  expect(doc).toContain(`<h1 class="r-title">${ARTICLE}</h1>`);
  expect(doc).toContain('1 min read');
  expect(doc).toContain('Then add one lamp at eye level.');
  // The page's own heading that repeats the title is not drawn twice.
  expect(doc).not.toContain(`<h1>${ARTICLE}</h1>`);
  expect(await page.evaluate(() => document.querySelector('[data-reader-modes]') !== null)).toBe(
    true,
  );

  await click(page, 'Mark as read', '[data-item-dock] button');
  await waitFor(
    page,
    () =>
      document.querySelector(
        '[data-item-dock] [data-read-toggle][data-active][aria-label="Mark as unread"]',
      ) !== null,
    undefined,
  );
  await page.keyboard.press('Escape');
  await waitFor(page, (s) => document.querySelector(s) === null, card(ARTICLE), 10_000);
  expect(await laterCount()).toBe('1');

  // Read later's Read side keeps it in reach (the design review, SR 10).
  await page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>('[role="radio"]')]
      .find((r) => r.textContent?.startsWith('Read'))!
      .click(),
  );
  await waitFor(page, () => location.hash === '#/later/read', undefined);
  await findCard(page, ARTICLE);

  // The library shows it read.
  await page.evaluate(() => (location.hash = '#/all'));
  await findCard(page, ARTICLE);
  const read = await page.evaluate((s) => {
    const host = document.querySelector(s)?.closest('[data-item]');
    return [host?.hasAttribute('data-read'), host?.querySelector('[data-mark="read"]') != null];
  }, card(ARTICLE));
  expect(read).toEqual([true, true]);
});

test('the context menu marks one read, and Undo brings it back', async () => {
  await page.evaluate(() => (location.hash = '#/later'));
  await findCard(page, SECOND);
  await menuOn(SECOND);
  await click(page, 'Mark as read', '[role="menuitem"]');
  await waitFor(page, (s) => document.querySelector(s) === null, card(SECOND), 10_000);
  expect(await laterCount()).toBe('0');
  // The newest toast is this one's (an earlier Undo may still be up): a real press on its Undo
  // (round 2's review; it was el.click() in the page, no pointer).
  await press(page, {
    selector: '.toast-stack > [role="status"]:last-child [data-toast-action]',
    text: 'Undo',
  });
  await findCard(page, SECOND);
  expect(await laterCount()).toBe('1');
});

test('a saved page offers Make readable, says while the copy is made, and joins Read later', async () => {
  await page.evaluate(() => (location.hash = '#/all'));
  await openCard(page, PLAIN);
  await click(page, 'Make readable', '[data-make-readable]');
  await waitFor(
    page,
    () => document.querySelector('[data-reader-state]') !== null,
    undefined,
    20_000,
  );
  expect(await page.evaluate(() => document.querySelector('[data-make-readable]'))).toBeNull();
  await page.keyboard.press('Escape');
  expect(await poll(laterCount, (n) => n === '2')).toBe('2');
  // The row reached the server, and another device has it.
  const { account } = seeded;
  const row = await poll(
    async () => {
      await account.sync();
      return account.store.row('reading_content', plainId);
    },
    (r) => r != null,
  );
  expect(['link_saved', 'preparing', 'available', 'failed', 'unsupported']).toContain(row?.state);
});

test('with the reader switch off a page offers no Make readable', async () => {
  const { account } = seeded;
  await account.write('items', uuid7(), {
    type: 'bookmark',
    title: 'Another plain page',
    source_url: 'https://plain.example.org/another',
    preview_checked_at: new Date().toISOString(),
  });
  await account.write('user_settings', account.userId, { ai_features: { reader: false } });
  await account.sync();
  await page.reload();
  await waitFor(page, () => document.querySelector('nav[aria-label]') !== null, undefined, 30_000);
  await openCard(page, 'Another plain page');
  await waitFor(page, () => document.querySelector('[data-pane="link"]') !== null, undefined);
  await pause(300);
  expect(await page.evaluate(() => document.querySelector('[data-make-readable]'))).toBeNull();
  await page.keyboard.press('Escape');
});

test('a saved page that says it is an article is in Read later and has Mark as read', async () => {
  // Web and extension capture save a page as a bookmark; its page facts say it is an article
  // (review finding 1): it wears the reading card and is a reading item without Make readable.
  const { account } = seeded;
  const title = 'A page that says it is an article';
  await account.write('items', uuid7(), {
    type: 'bookmark',
    title,
    source_url: 'https://news.example.org/story',
    source_domain: 'news.example.org',
    source_kind: 'article',
    source_kind_by: 'page',
    preview_checked_at: new Date().toISOString(),
  });
  await account.sync();
  await page.evaluate(() => (location.hash = '#/later'));
  await findCard(page, title);
  const before = await laterCount();
  await openCard(page, title);
  await click(page, 'Mark as read', '[data-item-dock] button');
  await waitFor(
    page,
    () =>
      document.querySelector(
        '[data-item-dock] [data-read-toggle][data-active][aria-label="Mark as unread"]',
      ) !== null,
    undefined,
  );
  await page.keyboard.press('Escape');
  await waitFor(page, (s) => document.querySelector(s) === null, card(title), 10_000);
  expect(Number(await laterCount())).toBe(Number(before) - 1);
});
