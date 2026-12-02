// e2e:web_stacks (WP-10.24, R-24 to R-28, 07 §4.6): a card dragged onto another and held makes a
// stack of two; a third dropped on the tile joins it; the stack's sheet renames and reorders, and
// both survive a reload; a member opens on top and Esc goes back to the sheet; a search shows the three items one by one; Unstack gives back three cards;
// ⌘-click and Shift-click select in Grid and List; two selected cards dragged onto a sidebar
// collection join it, with Undo. Drags are the browser's native events with a DataTransfer, as a
// person's drag fires them.
import { TestStack } from '@saver/extension/sync/testing/stack';
import type { Page } from 'puppeteer-core';
import { afterAll, beforeAll, expect, test } from 'vitest';
import {
  card,
  click,
  findCard,
  hasText,
  poll,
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

const PLANT = 'Monstera by the window';
const RUG = 'Kilim rug, faded red';
const CHAIR = 'Bent plywood chair';
const LAMP = 'Brass reading lamp';
let TITLES: Record<string, string> = {};

beforeAll(async () => {
  seeded = await seedLibrary(stack, 'web-stacks');
  web = await startWeb();
  page = await web.open('#/type/images');
  await signIn(page, seeded.user);
  TITLES = {
    [PLANT]: seeded.ids.plant,
    [RUG]: seeded.ids.rug,
    [CHAIR]: seeded.ids.chair,
    [LAMP]: seeded.ids.lamp,
  };
});

afterAll(async () => {
  await web?.close();
  if (seeded) await stack.deleteUser(seeded.user.id).catch(() => undefined);
});

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Drags the card titled `from` onto `onto` (a selector), holds it there `holdMs`, and drops: the
 * events a person's drag fires, sharing one DataTransfer.
 */
async function drag(from: string, onto: string, holdMs: number): Promise<void> {
  await findCard(page, from);
  await page.evaluate(
    (src, dst) => {
      const w = window as unknown as { __drag?: { dt: DataTransfer; src: Element; dst: Element } };
      const s = document.querySelector(src)!.closest('[data-item]')!;
      const d = document.querySelector(dst)!;
      const dt = new DataTransfer();
      const fire = (el: Element, type: string) =>
        el.dispatchEvent(
          new DragEvent(type, { dataTransfer: dt, bubbles: true, cancelable: true }),
        );
      fire(s, 'dragstart');
      fire(d, 'dragenter');
      fire(d, 'dragover');
      w.__drag = { dt, src: s, dst: d };
    },
    card(from),
    onto,
  );
  await pause(holdMs);
  await page.evaluate(() => {
    const w = window as unknown as { __drag?: { dt: DataTransfer; src: Element; dst: Element } };
    const { dt, src, dst } = w.__drag!;
    const fire = (el: Element, type: string) =>
      el.dispatchEvent(new DragEvent(type, { dataTransfer: dt, bubbles: true, cancelable: true }));
    fire(dst, 'dragover');
    fire(dst, 'drop');
    fire(src, 'dragend');
    delete w.__drag;
  });
}

const stackCount = () =>
  page.evaluate(() => document.querySelector('[data-stack] .stack-count')?.textContent ?? null);

const memberOrder = () =>
  page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>('[data-stack-sheet] [data-member]')].map(
      (e) => e.dataset.member!,
    ),
  );

test('drag and hold makes a stack; a third card joins it on its tile', async () => {
  await findCard(page, RUG);
  await drag(PLANT, `[data-item]:has(${card(RUG)}), ${card(RUG)}`, 650);
  await waitFor(page, () => document.querySelector('[data-stack]') !== null, undefined, 20_000);
  expect(await stackCount()).toBe('2');
  await hasText(page, 'Stack of 2');

  await drag(CHAIR, '[data-stack] [data-item]', 650);
  await waitFor(
    page,
    () => document.querySelector('[data-stack] .stack-count')?.textContent === '3',
    undefined,
    20_000,
  );
  // The three are one tile now: none of them shows on its own beside it (cards that leave the
  // grid fade out first).
  await waitFor(
    page,
    (titles) =>
      !titles.some((t) =>
        [...document.querySelectorAll('[data-item]')].some(
          (el) => !el.closest('[data-stack], .card-leave') && el.getAttribute('aria-label') === t,
        ),
      ),
    [PLANT, RUG, CHAIR],
  );
});

test('the sheet renames and reorders, and both survive a reload', async () => {
  await page.evaluate(() =>
    document.querySelector<HTMLElement>('[data-stack] [data-item]')!.click(),
  );
  await waitFor(page, () => document.querySelector('[data-stack-sheet]') !== null, undefined);
  await waitFor(page, () => location.hash.includes('stack='), undefined);

  const name = 'input[aria-label="Stack name"]';
  await page.click(name);
  await page.type(name, 'Reds');
  await page.keyboard.press('Enter');

  const before = await memberOrder();
  expect(before).toHaveLength(3);
  await page.evaluate(() =>
    document.querySelector<HTMLElement>('[data-stack-sheet] [data-member]')!.focus(),
  );
  await page.keyboard.down('Alt');
  await page.keyboard.press('ArrowRight');
  await page.keyboard.up('Alt');
  const moved = [before[1], before[0], before[2]];
  await waitFor(
    page,
    (want) =>
      [...document.querySelectorAll<HTMLElement>('[data-stack-sheet] [data-member]')]
        .map((e) => e.dataset.member)
        .join() === want,
    moved.join(),
  );

  // The engine pushes soon after a change; the server holds both before the reload.
  await poll(
    () => stack.select('stacks', { user_id: `eq.${seeded.user.id}` }),
    (rows) => rows.some((r) => r.name === 'Reds'),
  );
  await page.reload();
  await waitFor(
    page,
    () => document.querySelector('[data-stack-sheet]') !== null,
    undefined,
    30_000,
  );
  expect(await page.$eval(name, (el) => (el as HTMLInputElement).value)).toBe('Reds');
  await waitFor(
    page,
    (want) =>
      [...document.querySelectorAll<HTMLElement>('[data-stack-sheet] [data-member]')]
        .map((e) => e.dataset.member)
        .join() === want,
    moved.join(),
  );
  await page.keyboard.press('Escape');
  await waitFor(page, () => document.querySelector('[data-stack-sheet]') === null, undefined);
  await hasText(page, 'Reds');
});

test('a member opens on top of everything, and Esc goes back to the sheet', async () => {
  await page.evaluate(() =>
    document.querySelector<HTMLElement>('[data-stack] [data-item]')!.click(),
  );
  await waitFor(page, () => document.querySelector('[data-stack-sheet]') !== null, undefined);
  const first = (await memberOrder())[0];
  await page.focus(`[data-stack-sheet] [data-member="${first}"]`);
  await page.keyboard.press('Enter');
  await waitFor(page, (id) => location.hash.includes(`item=${id}`), first);
  // The item is what the user sees and uses: the modal sheet is not over it, nor holding the page.
  await waitFor(page, () => document.querySelector('[data-stack-sheet]') === null, undefined);
  await waitFor(
    page,
    () =>
      document.querySelector('[role="dialog"][aria-modal]') !== null &&
      getComputedStyle(document.body).pointerEvents !== 'none',
    undefined,
  );
  await page.keyboard.press('Escape');
  await waitFor(page, () => !location.hash.includes('item='), undefined);
  await waitFor(page, () => document.querySelector('[data-stack-sheet]') !== null, undefined);
  await page.keyboard.press('Escape');
  await waitFor(page, () => document.querySelector('[data-stack-sheet]') === null, undefined);
});

test('a search shows the stacked items one by one', async () => {
  await page.keyboard.down('Control');
  await page.keyboard.press('k');
  await page.keyboard.up('Control');
  await waitFor(
    page,
    () => document.activeElement?.hasAttribute('data-search') ?? false,
    undefined,
  );
  await page.keyboard.type('kilim');
  await waitFor(page, () => document.querySelector('[data-search-results]') !== null, undefined);
  await waitFor(
    page,
    (sel) => document.querySelector(sel) !== null && !document.querySelector('[data-stack]'),
    card(RUG),
  );
  await page.keyboard.press('Escape');
  await waitFor(page, () => document.querySelector('[data-search-results]') === null, undefined);
  await page.evaluate(() => (location.hash = '#/type/images'));
  await waitFor(page, () => document.querySelector('[data-stack]') !== null, undefined, 20_000);
});

test('Unstack gives back three cards', async () => {
  await page.evaluate(() =>
    document.querySelector<HTMLElement>('[data-stack] [data-item]')!.click(),
  );
  await waitFor(page, () => document.querySelector('[data-stack-sheet]') !== null, undefined);
  await page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>('[data-stack-sheet] button')]
      .find((b) => b.textContent?.trim() === 'Unstack')!
      .click(),
  );
  await waitFor(page, () => document.querySelector('[data-stack-sheet]') === null, undefined);
  await waitFor(page, () => document.querySelector('[data-stack]') === null, undefined);
  for (const title of [PLANT, RUG, CHAIR]) await findCard(page, title);
});

/** Presses a card with modifier keys, as the grid reads a press (mousedown, then click). */
async function press(title: string, keys: { metaKey?: boolean; shiftKey?: boolean }) {
  const id = TITLES[title];
  await waitFor(page, (i) => document.querySelector(`[data-item="${i}"]`) !== null, id);
  await page.evaluate(
    (i, k) => {
      const el = document.querySelector(`[data-item="${i}"]`)!;
      el.scrollIntoView({ block: 'center' });
      const init = { bubbles: true, cancelable: true, button: 0, ctrlKey: k.metaKey, ...k };
      el.dispatchEvent(new MouseEvent('mousedown', init));
      el.dispatchEvent(new MouseEvent('mouseup', init));
      el.dispatchEvent(new MouseEvent('click', init));
    },
    id,
    keys,
  );
}

/** The titles of the selected items, sorted. */
const selected = async () => {
  const ids = await page.evaluate(() =>
    [...document.querySelectorAll('[data-item][aria-selected="true"]')].map((e) =>
      e.getAttribute('data-item'),
    ),
  );
  return Object.keys(TITLES)
    .filter((title) => ids.includes(TITLES[title]))
    .sort();
};

const clearSelection = async () => {
  await page.evaluate(() =>
    document.querySelector<HTMLElement>('button[aria-label="Clear the selection"]')?.click(),
  );
  await waitFor(
    page,
    () => document.querySelector('[data-item][aria-selected="true"]') === null,
    undefined,
  );
};

const pickLayout = async (layout: string) => {
  await page.evaluate(() =>
    document.querySelector<HTMLElement>('[data-display-bar] button[aria-label="Layout"]')!.click(),
  );
  await waitFor(page, () => document.querySelector('[data-display-panel]') !== null, undefined);
  await page.evaluate((l) => {
    document.querySelector<HTMLElement>(`[data-layout-tile="${l}"]`)!.click();
  }, layout);
  await waitFor(
    page,
    (l) => document.querySelector(`[data-library-layout="${l}"] [data-item]`) !== null,
    layout,
    30_000,
  );
  await page.keyboard.press('Escape');
  await pause(800);
};

test('⌘-click and Shift-click select in Grid and List', async () => {
  for (const layout of ['grid', 'list']) {
    await pickLayout(layout);
    await press(LAMP, { metaKey: true });
    await press(PLANT, { metaKey: true });
    expect(await selected()).toEqual([LAMP, PLANT].sort());
    // ⌘-click again takes one out.
    await press(PLANT, { metaKey: true });
    expect(await selected()).toEqual([LAMP]);
    await press(PLANT, { metaKey: true });
    // Shift-click selects the range from the last pressed card, in the order shown.
    await press(LAMP, { shiftKey: true });
    const range = await selected();
    expect(range.length).toBeGreaterThanOrEqual(2);
    expect(range).toContain(LAMP);
    expect(range).toContain(PLANT);
    await clearSelection();
  }
  await pickLayout('masonry');
});

test('two selected cards dragged onto a sidebar collection join it, with Undo', async () => {
  await clearSelection();
  await press(RUG, { metaKey: true });
  await press(PLANT, { metaKey: true });
  expect(await selected()).toEqual([RUG, PLANT].sort());
  const row = 'nav li[data-drop-target="collection"]';
  await waitFor(
    page,
    (sel) =>
      [...document.querySelectorAll(sel)].some((li) => li.textContent?.includes('Lisbon trip')),
    row,
  );
  await page.evaluate((sel) => {
    const li = [...document.querySelectorAll(sel)].find((el) =>
      el.textContent?.includes('Lisbon trip'),
    )!;
    li.setAttribute('data-test-drop', '');
  }, row);
  await drag(RUG, '[data-test-drop]', 100);
  await hasText(page, 'Added 2 items to Lisbon trip');
  const members = async () =>
    (await stack.select('item_collections', { collection_id: `eq.${seeded.ids.trip}` }))
      .filter((r) => !r.deleted_at)
      .map((r) => r.item_id as string);
  await poll(members, (ids) => ids.includes(seeded.ids.rug) && ids.includes(seeded.ids.plant));

  // A real press on the toast's Undo (round 2's review; it was el.click() in the page).
  await click(page, 'Undo', '[data-toast-action]');
  const after = await poll(
    members,
    (ids) => !ids.includes(seeded.ids.rug) && !ids.includes(seeded.ids.plant),
  );
  // Undo takes out only what the drop added.
  expect(after).toEqual(expect.arrayContaining([seeded.ids.tiles, seeded.ids.tram]));
});
