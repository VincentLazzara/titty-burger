// e2e:web_page_cards_tab (the user, 2026-11-29: "Why are ALL cards always pinned to bottom? ... have
// them in their own tab, rename that tab Pins or Ideas ... I'd rather it be the whiteboard [on
// every tab]"; core/page/tabs.ts). A page shaped like the user's Organization page (a whiteboard
// in the body, then To Do and Notes) shows its cards on a Cards tab of their own and on no other;
// the tabs move with the arrow keys; renaming Cards to "Pins" writes its tab block; the whiteboard,
// shown on every tab, stays the same element across tabs (no reload); the cards' own menu puts
// them on every tab and back, the Pins tab hiding and coming back with its name; all kept on reload.
import { uuid7 } from '@saver/extension/sync/hlc';
import { TestStack } from '@saver/extension/sync/testing/stack';
import type { Page } from 'puppeteer-core';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { cardsTabId, pageBlockId, placeId } from '../src/core/page/ids';
import { click, poll, signIn, startWeb, waitFor, type WebHarness } from './harness';
import { seedLibrary, type Seeded } from './seed';

const stack = new TestStack();
let seeded: Seeded;
let web: WebHarness | undefined;
let page: Page;
const org = uuid7();
const board = uuid7();
const todo = uuid7();
const notes = uuid7();
const shelf = uuid7();
const hooks = uuid7();
const HOOKS = 'Spare hooks';
const ITEMS = ['Twist dispenser', 'Clear rag bin', 'Canvas hamper'];

const doc = (text: string) => ({ type: 'paragraph', content: [{ type: 'text', text }] });

beforeAll(async () => {
  seeded = await seedLibrary(stack, 'web-page-cards-tab');
  const { account } = seeded;
  await account.write('collections', org, {
    name: 'Organization',
    sort_key: 'zz',
    parent_id: null,
  });
  for (const title of ITEMS) {
    const id = uuid7();
    await account.write('items', id, { type: 'note', title });
    await account.editNote(id, `${title}: notes`);
    await account.addToCollection(id, org);
  }
  // A card in a row on To Do: not one of the cards the Cards tab holds, until dragged there.
  await account.write('items', hooks, { type: 'note', title: HOOKS });
  await account.editNote(hooks, `${HOOKS}: notes`);
  await account.addToCollection(hooks, org);
  await account.write('collection_places', placeId(org, hooks), {
    collection_id: org,
    item_id: hooks,
    block_id: shelf,
    sort_key: 'V',
  });
  const blocks: [string, Record<string, unknown>][] = [
    [pageBlockId(org), { parent_id: null, kind: 'page', sort_key: null, block_props: {} }],
    [
      board,
      {
        parent_id: null,
        kind: 'board',
        sort_key: 'zt',
        block_props: { title: 'Plan board', height: 360 },
      },
    ],
    [todo, { parent_id: null, kind: 'tab', sort_key: 'V', block_props: { name: 'To Do' } }],
    [
      shelf,
      {
        parent_id: todo,
        kind: 'row',
        sort_key: 'a',
        block_props: { title: 'Shelf', layout: 'grid' },
      },
    ],
    [notes, { parent_id: null, kind: 'tab', sort_key: 'l', block_props: { name: 'Notes' } }],
    [
      uuid7(),
      {
        parent_id: todo,
        kind: 'text',
        sort_key: 'V',
        block_props: { style: 'todo', checked: false, doc: doc('Under Sink') },
      },
    ],
    [
      uuid7(),
      {
        parent_id: notes,
        kind: 'text',
        sort_key: 'V',
        block_props: { style: 'body', doc: doc('Rags and laundry') },
      },
    ],
  ];
  for (const [id, fields] of blocks) {
    await account.write('page_blocks', id, { collection_id: org, ...fields });
  }
  await account.sync();
  await account.upload();
  await account.sync();

  web = await startWeb();
  page = await web.open(`#/c/${org}`);
  await page.setViewport({ width: 1280, height: 1000 });
  await signIn(page, seeded.user);
  await waitFor(page, () => document.querySelector('[role="tablist"]') !== null, undefined, 30_000);
});

afterAll(async () => {
  await web?.close();
  if (seeded) await stack.deleteUser(seeded.user.id).catch(() => undefined);
});

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const tabNames = () =>
  page.evaluate(() =>
    [...document.querySelectorAll('[role="tablist"] [role="tab"]')].map((t) => t.textContent),
  );
/** The tab on show, and what its panel holds. */
const shown = () =>
  page.evaluate(() => {
    const panel = document.querySelector('[role="tabpanel"]');
    const tab = document.getElementById(panel?.getAttribute('aria-labelledby') ?? '');
    return {
      tab: tab?.textContent ?? null,
      selected: document.querySelector('[role="tab"][aria-selected="true"]')?.textContent ?? null,
      focused:
        document.activeElement?.getAttribute('role') === 'tab'
          ? document.activeElement.textContent
          : null,
      cards: [...document.querySelectorAll('.page-rest [data-item]')].length,
      board: document.querySelector('[data-kind="board"]') !== null,
      frozen: document.querySelector('[data-frozen][data-kind="board"]') !== null,
    };
  });
const pickTab = async (name: string) => {
  await click(page, name, '[role="tab"]');
  await waitFor(
    page,
    (n) => document.querySelector('[role="tab"][aria-selected="true"]')?.textContent === n,
    name,
  );
  await pause(150);
};
/** Opens a Radix menu: it opens on the pointer going down, not on a click. */
const openMenu = (selector: string) =>
  page.evaluate((sel) => {
    const el = [...document.querySelectorAll<HTMLElement>(sel)].find(
      (e) => e.offsetParent !== null,
    )!;
    el.scrollIntoView({ block: 'center' });
    el.dispatchEvent(
      new PointerEvent('pointerdown', { bubbles: true, button: 0, pointerType: 'mouse' }),
    );
  }, selector);

test('the cards have a tab of their own, last, and show on no other tab', async () => {
  expect(await tabNames()).toEqual(['Overview', 'To Do', 'Notes', 'Cards']);
  expect(await shown()).toMatchObject({ tab: 'Overview', cards: 0, board: true });
  await pickTab('To Do');
  expect(await shown()).toMatchObject({ tab: 'To Do', cards: 0, board: false });
  await pickTab('Cards');
  await waitFor(
    page,
    () => document.querySelectorAll('.page-rest [data-item]').length === 3,
    undefined,
  );
  expect(await shown()).toMatchObject({ tab: 'Cards', cards: 3 });
  // Not "This tab is empty": the cards are what it holds.
  expect(await page.$('[data-tab-empty]')).toBeNull();
});

test('the arrow keys move between the tabs, the Cards tab among them', async () => {
  await page.focus('[role="tab"][aria-selected="true"]');
  await page.keyboard.press('Home');
  await waitFor(page, () => document.activeElement?.textContent === 'Overview', undefined);
  await page.keyboard.press('ArrowLeft');
  await waitFor(page, () => document.activeElement?.textContent === 'Cards', undefined);
  expect(await shown()).toMatchObject({ selected: 'Cards', focused: 'Cards', cards: 3 });
});

test('renamed "Pins", the Cards tab gets its block and keeps the cards', async () => {
  await page.evaluate(() => {
    const el = [...document.querySelectorAll<HTMLElement>('[role="tab"]')].find(
      (t) => t.textContent === 'Cards',
    )!;
    el.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
  });
  await page.waitForSelector('textarea[aria-label="Tab name"]');
  await page.type('textarea[aria-label="Tab name"]', 'Pins');
  await page.keyboard.press('Enter');
  await waitFor(
    page,
    () => [...document.querySelectorAll('[role="tab"]')].some((t) => t.textContent === 'Pins'),
    undefined,
  );
  expect(await tabNames()).toEqual(['Overview', 'To Do', 'Notes', 'Pins']);
  expect(await shown()).toMatchObject({ tab: 'Pins', cards: 3 });
  const rows = await poll(
    () => stack.select('page_blocks', { collection_id: `eq.${org}`, kind: 'eq.tab' }),
    (r) => r.some((b) => (b.block_props as Record<string, unknown>)?.name === 'Pins'),
    30_000,
  );
  expect(
    rows.find((b) => (b.block_props as Record<string, unknown>)?.name === 'Pins')?.block_props,
  ).toEqual({
    cards: true,
    name: 'Pins',
  });
});

test('the whiteboard shown on every tab stays the same element from tab to tab', async () => {
  await pickTab('Overview');
  await openMenu(`[data-block="${board}"] .page-block-more`);
  await click(page, 'Show on every tab', '[role="menuitemcheckbox"]');
  await waitFor(
    page,
    () => document.querySelector('[data-frozen][data-kind="board"]') !== null,
    undefined,
  );
  await page.evaluate((id) => {
    (window as unknown as { boardEl: Element | null }).boardEl = document.querySelector(
      `[data-block="${id}"]`,
    );
  }, board);
  for (const name of ['To Do', 'Notes', 'Pins']) {
    await pickTab(name);
    expect(await shown()).toMatchObject({ tab: name, frozen: true });
    // Above the tab's own blocks, and the very element it was on Overview (nothing reloads).
    expect(
      await page.evaluate((id) => {
        const el = document.querySelector(`[data-block="${id}"]`);
        const first = document.querySelector('[role="tabpanel"] [data-block]');
        return el === (window as unknown as { boardEl: Element | null }).boardEl && first === el;
      }, board),
    ).toBe(true);
  }
});

test('the cards’ menu puts them on every tab, and back in Pins', async () => {
  await openMenu('[data-cards-place]');
  await click(page, 'On every tab', '[role="menuitemradio"]');
  // Pins held only the cards: it waits hidden, and every tab shows them.
  await waitFor(
    page,
    () => ![...document.querySelectorAll('[role="tab"]')].some((t) => t.textContent === 'Pins'),
    undefined,
  );
  expect(await tabNames()).toEqual(['Overview', 'To Do', 'Notes']);
  await pickTab('To Do');
  expect(await shown()).toMatchObject({ tab: 'To Do', cards: 3 });
  await openMenu('[data-cards-place]');
  await click(page, 'In a tab of their own', '[role="menuitemradio"]');
  await waitFor(
    page,
    () => [...document.querySelectorAll('[role="tab"]')].some((t) => t.textContent === 'Pins'),
    undefined,
  );
  // Back with its name and place; the page follows the cards there, and the focus with them.
  expect(await tabNames()).toEqual(['Overview', 'To Do', 'Notes', 'Pins']);
  await waitFor(
    page,
    () => document.querySelector('[role="tab"][aria-selected="true"]')?.textContent === 'Pins',
    undefined,
  );
  expect(await shown()).toMatchObject({ tab: 'Pins', cards: 3 });
  await waitFor(
    page,
    () => document.activeElement?.hasAttribute('data-cards-place') === true,
    undefined,
  );
});

test('all kept on reload', async () => {
  await pause(1500);
  await page.reload();
  await waitFor(page, () => document.querySelector('[role="tablist"]') !== null, undefined, 30_000);
  expect(await tabNames()).toEqual(['Overview', 'To Do', 'Notes', 'Pins']);
  await pickTab('Notes');
  expect(await shown()).toMatchObject({ tab: 'Notes', cards: 0, frozen: true });
  await pickTab('Pins');
  expect(await shown()).toMatchObject({ tab: 'Pins', cards: 3, frozen: true });
});

test('a card dragged from a row on To Do onto the Pins tab goes to Everything else', async () => {
  await pickTab('To Do');
  const card = `[data-cell] [data-item][aria-label="${HOOKS}"]`;
  await waitFor(page, (sel) => document.querySelector(sel) !== null, card);
  const point = (sel: string) =>
    page.evaluate((s) => {
      const el = document.querySelector(s)!;
      el.scrollIntoView({ block: 'center' });
      const r = el.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    }, sel);
  const start = await point(card);
  await page.mouse.move(start.x, start.y);
  await page.mouse.down();
  try {
    // The tab bar is above: read where the Pins tab is once the drag has started.
    await page.mouse.move(start.x + 6, start.y + 6);
    await pause(120);
    const end = await page.evaluate(() => {
      const el = [...document.querySelectorAll('[role="tab"]')].find(
        (t) => t.textContent === 'Pins',
      )!;
      const r = el.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    });
    for (let i = 1; i <= 24; i++) {
      await page.mouse.move(
        start.x + ((end.x - start.x) * i) / 24,
        start.y + ((end.y - start.y) * i) / 24,
      );
      await pause(16);
    }
    // Near the top edge the page scrolls toward the tab bar: follow the tab until it is under the
    // pointer.
    for (let i = 0; i < 12; i++) {
      const at = await page.evaluate(() => {
        const el = [...document.querySelectorAll('[role="tab"]')].find(
          (t) => t.textContent === 'Pins',
        )!;
        const r = el.getBoundingClientRect();
        return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
      });
      await page.mouse.move(at.x, at.y);
      await pause(120);
    }
    // The tab lights up as the drop target.
    await waitFor(
      page,
      () => document.querySelector('[data-tab-wrap][data-over]') !== null,
      undefined,
    );
  } finally {
    await page.mouse.up();
  }
  // The click on the tab comes once the drop is over, as a person's would: for 50 ms after a drag
  // ends dnd-kit stops every click (@dnd-kit/core 6.3.1, so the drop's own click does nothing),
  // and a click sent at once was lost now and then (integration check 2026-11-29).
  await waitFor(page, () => document.querySelector('[data-lifted]') === null, undefined);
  await pause(120);
  await pickTab('Pins');
  await waitFor(
    page,
    () => document.querySelectorAll('.page-rest [data-item]').length === 4,
    undefined,
  );
  const rows = await poll(
    () => stack.select('collection_places', { id: `eq.${placeId(org, hooks)}` }),
    (r) => r.length === 1 && r[0].block_id === null,
    30_000,
  );
  expect(rows[0].block_id).toBeNull();
  // The Cards tab block has the id every browser computes for this page.
  const tabs = await stack.select('page_blocks', { id: `eq.${cardsTabId(org)}` });
  expect(tabs[0]?.block_props).toEqual({ cards: true, name: 'Pins' });
});
