// e2e:web_polish (WP-10.29, F9; audit #28, #50): the keyboard paths through the app on a
// production build. ⌘K (Ctrl+K) goes to the search and Escape steps back out of it; Tab walks the
// sidebar, the capture box, the collections, the cards and a toast's Undo (audit AU-1); Escape closes a collection page's inspector from the
// page and gives the focus back to the button that opened it; and Settings names no browser in
// its keep-offline copy (the library runs in any browser).
import { uuid7 } from '@saver/extension/sync/hlc';
import { TestStack } from '@saver/extension/sync/testing/stack';
import type { Page } from 'puppeteer-core';
import { afterAll, beforeAll, expect, test } from 'vitest';
import {
  accountMenu,
  card,
  click,
  findCard,
  signIn,
  startWeb,
  waitFor,
  type WebHarness,
} from './harness';
import { pageBlockId } from '../src/core/page/ids';
import { seedLibrary, type Seeded } from './seed';

const stack = new TestStack();
let seeded: Seeded;
let web: WebHarness;
let page: Page;
/** The to-do written on Lisbon trip's page. */
let PANTRY = '';

const focusIn = (selector: string) =>
  page.evaluate((sel) => document.activeElement?.closest(sel) !== null, selector);

beforeAll(async () => {
  seeded = await seedLibrary(stack, 'web-polish');
  // Lisbon trip's page: a Notes tab, then a To Do tab with a to-do written on it (audit AU-7).
  const trip = seeded.ids.trip;
  const doc = (text: string) => ({ type: 'paragraph', content: [{ type: 'text', text }] });
  const notesTab = uuid7();
  const todoTab = uuid7();
  PANTRY = uuid7();
  const blocks: [string, Record<string, unknown>][] = [
    [pageBlockId(trip), { parent_id: null, kind: 'page', sort_key: null, block_props: {} }],
    [notesTab, { parent_id: null, kind: 'tab', sort_key: 'V', block_props: { name: 'Notes' } }],
    [todoTab, { parent_id: null, kind: 'tab', sort_key: 'l', block_props: { name: 'To Do' } }],
    [
      uuid7(),
      {
        parent_id: notesTab,
        kind: 'text',
        sort_key: 'V',
        block_props: { style: 'body', doc: doc('Trams before nine') },
      },
    ],
    [
      PANTRY,
      {
        parent_id: todoTab,
        kind: 'text',
        sort_key: 'V',
        block_props: { style: 'todo', checked: false, doc: doc('Pantry Closet') },
      },
    ],
  ];
  for (const [id, fields] of blocks)
    await seeded.account.write('page_blocks', id, { collection_id: trip, ...fields });
  await seeded.account.sync();
  await seeded.account.upload();
  await seeded.account.sync();
  web = await startWeb();
  page = await web.open('#/');
  // The keyboard paths are checked at desktop width (F16, checklist:WEB-12).
  await page.setViewport({ width: 1280, height: 1000 });
  await signIn(page, seeded.user);
});

afterAll(async () => {
  await web?.close();
  if (seeded) await stack.deleteUser(seeded.user.id).catch(() => undefined);
});

test('⌘K goes to the search and Escape steps back out of it', async () => {
  // ⌘K works from anywhere, a text field too (ui/search/keys.ts): no focus to move first.
  await page.keyboard.down('Control');
  await page.keyboard.press('k');
  await page.keyboard.up('Control');
  await waitFor(
    page,
    () => document.activeElement?.hasAttribute('data-search') === true,
    undefined,
  );
  await page.keyboard.type('lamp');
  // One step back per press: the typing, then out of the search.
  await page.keyboard.press('Escape');
  await waitFor(
    page,
    () => (document.activeElement as HTMLInputElement | null)?.value === '',
    undefined,
  );
  await page.keyboard.press('Escape');
  await waitFor(
    page,
    () => document.activeElement?.hasAttribute('data-search') !== true,
    undefined,
  );
});

// Real Tab presses only, no fallback (audit AU-1, P9): this walk once fell back to calling focus()
// on each control when the real walk failed, and that hid a trap: the search's Filters button
// rendered only while the field had the focus, so Tab unmounted it, the focus fell to the body and
// the next Tab went back to the search, forever. With a card just trashed (its toast offers Undo),
// the walk goes from the top through the sidebar (search, capture box, collections) into the main
// pane and its cards, and on to the toast's Undo, never landing on the body on the way.
test('Tab walks the sidebar, the capture box, the collections, the cards and the toast', async () => {
  // A fresh load: the Tab order starts at the top of the page.
  await page.evaluate(() => (location.hash = '#/all'));
  await page.reload();
  await waitFor(page, () => document.querySelector('[data-item]') !== null, undefined, 30_000);
  const where = () =>
    page.evaluate(() => {
      const el = document.activeElement;
      if (!el || el === document.body || el === document.documentElement) return 'none';
      if (el.closest('[data-skip-link]')) return 'skip';
      if (el.closest('[data-toast-action]')) return 'toast';
      if (el.closest('.sb-search')) return 'search';
      if (el.closest('[data-capture-bar]')) return 'capture';
      if (el.closest('nav[aria-label] a[href^="#/c/"]')) return 'collections';
      if (el.closest('[data-place="tag"]')) return 'tag';
      if (el.closest('nav[aria-label]')) return 'sidebar';
      // The card itself, or a control in its action bar.
      if (el.hasAttribute('data-item')) return 'card';
      if (el.closest('[data-item]')) return 'card-bar';
      if (el.closest('[data-display-bar]')) return 'display';
      if (el.closest('.main-pane')) return 'main';
      return 'other';
    });
  const seen: string[] = [];
  const stops: string[] = [];
  const cards = new Set<string>();
  let trashed: string | null = null;
  for (let i = 0; i < 200 && !seen.includes('toast'); i++) {
    await page.keyboard.press('Tab');
    const part = await where();
    stops.push(part);
    if (seen.at(-1) !== part) seen.push(part);
    if (part === 'card' || part === 'card-bar')
      cards.add(
        await page.evaluate(
          () => document.activeElement?.closest('[data-item]')?.getAttribute('data-item') ?? '',
        ),
      );
    if (part === 'card' && !trashed) {
      // Delete on the card Tab landed on trashes it, with Undo in the toast; the focus goes to
      // the next card, never to the body.
      trashed = await page.evaluate(() => document.activeElement!.getAttribute('data-item'));
      await page.keyboard.press('Delete');
      await waitFor(page, () => document.querySelector('[data-toast-action]') !== null, undefined);
      await waitFor(
        page,
        (id) => {
          const el = document.activeElement;
          return el?.hasAttribute('data-item') === true && el.getAttribute('data-item') !== id;
        },
        trashed,
      );
      cards.clear();
    }
  }
  const at = (part: string) => seen.indexOf(part);
  // The first stop is "Skip to library".
  expect(stops[0]).toBe('skip');
  // The tag list is one stop (3 tags in the seed), not a link and a More button per tag.
  expect(stops.filter((s) => s === 'tag')).toHaveLength(1);
  // Tab enters the grid on a card itself, then its action bar; the other cards are not stops.
  expect(stops[stops.indexOf('card') + 1]).toBe('card-bar');
  // After the trash, the walk goes on from the card that took the focus, through its bar only.
  expect(cards.size).toBe(1);
  // In order, each reached by Tab.
  expect(at('search')).toBeGreaterThanOrEqual(0);
  expect(at('capture')).toBeGreaterThan(at('search'));
  expect(at('collections')).toBeGreaterThan(at('capture'));
  expect(at('card')).toBeGreaterThan(at('collections'));
  expect(at('toast')).toBeGreaterThan(at('card'));
  // The focus never fell to the body on the way.
  expect(stops.filter((s) => s === 'none')).toEqual([]);
  // Every control on the way showed where the focus was.
  const ring = await page.evaluate(() => {
    const el = document.activeElement as HTMLElement;
    const s = getComputedStyle(el);
    return s.outlineStyle !== 'none' || s.boxShadow !== 'none';
  });
  expect(ring).toBe(true);
  // Return on the toast's Undo brings the card back.
  await page.keyboard.press('Enter');
  await waitFor(page, (id) => document.querySelector(`[data-item="${id}"]`) !== null, trashed);
});

// The way past the sidebar (AU-1 follow-up): "Skip to library" is the first Tab stop, Return on it
// puts the focus in the main pane, and the next Tab is the grid's card. The tag list is one stop
// where ↓ moves to the next tag, → to its More button and ← back.
test('Skip to library, and the tag list moves with the arrows', async () => {
  await page.evaluate(() => (location.hash = '#/all'));
  await waitFor(page, () => document.querySelector('[data-item]') !== null, undefined, 30_000);
  // A fresh load starts the Tab order at the top: the first stop is "Skip to library".
  await page.reload();
  await waitFor(page, () => document.querySelector('[data-item]') !== null, undefined, 30_000);
  await page.keyboard.press('Tab');
  expect(await page.evaluate(() => document.activeElement?.hasAttribute('data-skip-link'))).toBe(
    true,
  );
  await page.keyboard.press('Enter');
  expect(await page.evaluate(() => document.activeElement?.id)).toBe('library-main');
  let presses = 2;
  while (presses < 15) {
    await page.keyboard.press('Tab');
    presses += 1;
    if (await page.evaluate(() => document.activeElement?.hasAttribute('data-item'))) break;
  }
  expect(await page.evaluate(() => document.activeElement?.hasAttribute('data-item'))).toBe(true);
  expect(presses).toBeLessThanOrEqual(15);

  // The tag list: Tab to it, then the arrows.
  await page.mouse.click(3, 3);
  const tagHref = () =>
    page.evaluate(() =>
      document.activeElement?.closest('[data-place="tag"]')
        ? (document.activeElement.getAttribute('href') ??
          `more:${document.activeElement.closest('li')?.querySelector('a')?.getAttribute('href')}`)
        : null,
    );
  let first: string | null = null;
  for (let i = 0; i < 80 && !first; i++) {
    await page.keyboard.press('Tab');
    first = await tagHref();
  }
  expect(first).toMatch(/^#\/tag\//);
  await page.keyboard.press('ArrowDown');
  const second = await tagHref();
  expect(second).toMatch(/^#\/tag\//);
  expect(second).not.toBe(first);
  await page.keyboard.press('ArrowRight');
  expect(await tagHref()).toBe(`more:${second}`);
  await page.keyboard.press('ArrowLeft');
  expect(await tagHref()).toBe(second);
  await page.keyboard.press('End');
  const last = await tagHref();
  await page.keyboard.press('Home');
  expect(await tagHref()).toBe(first);
  expect(last).not.toBe(first);
  // One more Tab leaves the list.
  await page.keyboard.press('Tab');
  expect(await tagHref()).toBeNull();
});

// Real ⌘Z (audit AU-4): it used to do nothing after a library action, and only the toast's Undo
// undid. Now ⌘Z undoes the last one (here a card trashed with Delete, then a tag added in the
// overlay, ⌘Z pressed from the emptied tag field) and ⇧⌘Z redoes it.
test('⌘Z undoes a card trashed with Delete and a tag added in the overlay', async () => {
  const cmd = async (key: string, shift = false) => {
    await page.keyboard.down('Meta');
    if (shift) await page.keyboard.down('Shift');
    await page.keyboard.press(key as never);
    if (shift) await page.keyboard.up('Shift');
    await page.keyboard.up('Meta');
  };
  await page.evaluate(() => (location.hash = '#/all'));
  const title = 'Linen curtain, oat';
  await findCard(page, title);
  const sel = card(title);
  const shown = (s: string) => document.querySelector(s) !== null;
  // ⌘-click selects the card (a plain click opens it).
  await page.keyboard.down('Meta');
  await page.click(sel);
  await page.keyboard.up('Meta');
  const trashed = await page.evaluate(
    (s) => document.querySelector(s)!.closest('[data-item]')!.getAttribute('data-item'),
    sel,
  );
  await page.keyboard.press('Delete');
  await waitFor(page, (s) => document.querySelector(s) === null, sel);
  // The focus went to the next card, not to the body.
  await waitFor(
    page,
    (id) => {
      const el = document.activeElement;
      return el?.hasAttribute('data-item') === true && el.getAttribute('data-item') !== id;
    },
    trashed,
  );
  await cmd('z');
  await waitFor(page, shown, sel);
  await cmd('z', true);
  await waitFor(page, (s) => document.querySelector(s) === null, sel);
  await cmd('z');
  await waitFor(page, shown, sel);

  // A tag added in the overlay, then ⌘Z with the focus still in the emptied field.
  await page.click(sel);
  await waitFor(page, () => document.querySelector('[data-library-overlay]') !== null, undefined);
  await page.click('[data-library-overlay] [data-add-chip="tag"]');
  await waitFor(
    page,
    () => document.activeElement?.hasAttribute('data-tag-input') === true,
    undefined,
  );
  await page.keyboard.type('zz undo');
  await page.keyboard.press('Enter');
  const tagged = (want: boolean) =>
    [...document.querySelectorAll('[data-library-overlay] [data-chip="tag"]')].some((c) =>
      c.textContent?.includes('zz undo'),
    ) === want;
  await waitFor(page, tagged, true);
  expect(await page.evaluate(() => document.activeElement?.hasAttribute('data-tag-input'))).toBe(
    true,
  );
  await cmd('z');
  await waitFor(page, tagged, false);
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await waitFor(page, () => document.querySelector('[data-library-overlay]') === null, undefined);
});

// ⌘K finds text written on a collection page (audit AU-7: "Pantry Closet", a to-do on a page,
// gave 0 results), and choosing the hit opens the page on that line's tab, scrolled to it and
// marked.
test('⌘K finds a to-do written on a page and opens the page at it', async () => {
  await page.evaluate(() => (location.hash = '#/'));
  // ⌘K works from any field but the page editor (it makes a link): Home, with no item open.
  await waitFor(
    page,
    () =>
      !document.querySelector('[role="dialog"][aria-modal]') &&
      !document.activeElement?.closest('[contenteditable="true"]'),
    undefined,
  );
  await page.keyboard.down('Meta');
  await page.keyboard.press('k');
  await page.keyboard.up('Meta');
  await waitFor(
    page,
    () => document.activeElement?.hasAttribute('data-search') === true,
    undefined,
  );
  // The count beside the heading counts what the results show, cards and page lines (round 2:
  // "Results for “Pantry Closet” 0" stood over one page line). "tram" finds a card and a line.
  const counts = () =>
    page.evaluate(() => ({
      count: Number(document.querySelector('[data-results] h1')?.nextElementSibling?.textContent),
      cards: document.querySelectorAll('[data-search-results] [data-item]').length,
      lines: document.querySelectorAll('[data-page-hit]').length,
    }));
  await page.keyboard.type('tram');
  await waitFor(
    page,
    () =>
      document.querySelector('[data-page-hit]') !== null &&
      document.querySelector('[data-search-results] [data-item]') !== null,
    undefined,
  );
  const tram = await counts();
  expect(tram.cards).toBeGreaterThan(0);
  expect(tram.lines).toBe(1);
  expect(tram.count).toBe(tram.cards + tram.lines);
  await page.keyboard.down('Meta');
  await page.keyboard.press('a');
  await page.keyboard.up('Meta');
  await page.keyboard.press('Backspace');
  await page.keyboard.type('pantry clos');
  await waitFor(
    page,
    () =>
      document.querySelector('[data-page-hit]')?.textContent?.includes('Pantry Closet') === true,
    undefined,
  );
  expect(await counts()).toEqual({ count: 1, cards: 0, lines: 1 });
  const hit = await page.evaluate(() => {
    const a = document.querySelector<HTMLElement>('[data-page-hit]')!;
    return { id: a.dataset.pageHit, text: a.innerText };
  });
  expect(hit.id).toBe(PANTRY);
  expect(hit.text).toContain('Pantry Closet');
  expect(hit.text).toContain('Lisbon trip');
  await page.click('[data-page-hit]');
  await waitFor(
    page,
    (id) => document.querySelector(`[data-block="${id}"][data-search-hit]`) !== null,
    PANTRY,
  );
  const at = await page.evaluate((id) => {
    const el = document.querySelector(`[data-block="${id}"]`)!;
    const r = el.getBoundingClientRect();
    return {
      hash: location.hash,
      tab: document.querySelector('[role="tab"][aria-selected="true"]')?.textContent,
      onScreen: r.top >= 0 && r.bottom <= innerHeight,
      searching: document.querySelector('[data-search-results]') !== null,
    };
  }, PANTRY);
  expect(at.hash).toBe(`#/c/${seeded.ids.trip}`);
  expect(at.tab).toBe('To Do');
  expect(at.onScreen).toBe(true);
  expect(at.searching).toBe(false);
  // Off the page again, so the next test's wait for a page is for its own.
  await page.evaluate(() => (location.hash = '#/'));
  await waitFor(page, () => document.querySelector('[data-page]') === null, undefined);
});

test('Escape closes the inspector from the page and gives the focus back', async () => {
  await page.evaluate((id) => (location.hash = `#/c/${id}`), seeded.ids.home);
  await waitFor(page, () => document.querySelector('[data-page]') !== null, undefined, 30_000);
  await click(page, 'Customize', '.page-actions button');
  await waitFor(page, () => document.querySelector('[data-inspector-panel]') !== null, undefined);
  // The focus moves into the panel (a frame after it opens).
  await waitFor(
    page,
    () => document.activeElement?.closest('[data-inspector-panel]') != null,
    undefined,
  );
  expect(await focusIn('[data-inspector-panel]')).toBe(true);
  // From the page, not from the panel: Escape still puts it away.
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.keyboard.press('Escape');
  await waitFor(page, () => document.querySelector('[data-inspector-panel]') === null, undefined);

  await click(page, 'Customize', '.page-actions button');
  await waitFor(page, () => document.querySelector('[data-inspector-panel]') !== null, undefined);
  await page.keyboard.press('Escape');
  await waitFor(page, () => document.querySelector('[data-inspector-panel]') === null, undefined);
  // Back on the button that opened it.
  await waitFor(page, () => document.activeElement?.closest('.page-actions') !== null, undefined);
});

test('Settings names no browser in its keep-offline copy', async () => {
  await accountMenu(page, 'Settings');
  await waitFor(page, () => document.querySelector('[role="dialog"]') !== null, undefined);
  // The keep-offline field only: the device's own name ("Web · Firefox on Linux") may name one.
  const text = await page.evaluate(() => {
    const dialog = document.querySelector<HTMLElement>('[role="dialog"]')!;
    const fields = [...dialog.querySelectorAll<HTMLElement>('.py-3')];
    return fields.find((f) => f.innerText.includes('Keep library on this computer'))?.innerText;
  });
  expect(text).toBeTruthy();
  expect(text).not.toMatch(/Firefox|Chrome|Safari/);
  await page.keyboard.press('Escape');
  await waitFor(page, () => document.querySelector('[role="dialog"]') === null, undefined);
});
