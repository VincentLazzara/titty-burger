// e2e:web_rail_drop (round 2, 2026-11-29: "the rail flyout's child rows take drops through the
// same hook, but no test drives them"): with the sidebar folded to its rail, a parent's tile opens
// its flyout on a resting pointer, also mid-drag, and every row of the flyout takes the drop.
// - A page card (dnd-kit, pointer events) onto a leaf tile (Office) and onto a grandchild row
//   (Apartment > Bathroom > Sink): the row lights "Add to Sink", the card joins Sink, and the menu
//   closes after the drop (before, only a native drop closed it).
// - A page card of Apartment onto its child's row (Bedroom): "Move to Bedroom", and the menu
//   closes after that move too.
// - A stack member dragged out of its sheet onto a flyout row (round 2's other fix): out of the
//   stack, into Sink.
// - A library card drags natively (HTML5). Headless Firefox under WebDriver BiDi never finishes a
//   native drop (dragstart, dragenter and dragover come, drop and dragend never do), so that path
//   can't be shown with a real gesture: the last test records what the real gesture does deliver
//   and fails if that ever changes, and vitest:rail_flyout_drop covers the native drop itself.
//   Native drop not run.
import { TestStack } from '@saver/extension/sync/testing/stack';
import { uuid7 } from '@saver/extension/sync/hlc';
import type { Page } from 'puppeteer-core';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { poll, press, signIn, startWeb, waitFor, type WebHarness } from './harness';
import { BASKET, seedTree, SHADE } from './nested';
import { seedLibrary, type Seeded } from './seed';

const stack = new TestStack();
let seeded: Seeded;
let web: WebHarness;
let page: Page;
let ids: Record<string, string>;
let pics = '';

beforeAll(async () => {
  seeded = await seedLibrary(stack, 'web-rail-drop');
  ids = { ...seeded.ids, ...(await seedTree(seeded)) };
  const { account } = seeded;
  pics = uuid7();
  await account.write('stacks', pics, { origin: 'manual', name: 'Three pictures' });
  for (const [i, id] of [ids.chair, ids.plant, ids.rug].entries()) {
    await account.write('items', id, { stack_id: pics, stack_key: 'FGH'[i] });
  }
  await account.sync();
  web = await startWeb();
  page = await web.open(`#/c/${ids.bed}`);
  await page.setViewport({ width: 1280, height: 900 });
  await signIn(page, seeded.user);
  await waitFor(page, (sel) => document.querySelector(sel) !== null, cardSel(SHADE), 30_000);
  await press(page, { selector: 'button', text: 'Fold the sidebar' });
  await waitFor(page, () => document.querySelector('a.sb-rail-coll') !== null, undefined);
});

afterAll(async () => {
  await web?.close();
  if (seeded) await stack.deleteUser(seeded.user.id).catch(() => undefined);
});

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const cardSel = (title: string) => `[data-page] [data-cell] [data-item][aria-label="${title}"]`;
const tileSel = (name: string) => `nav a.sb-rail-coll[aria-label="${name}"]`;
/** A row of the open flyout, by its name. */
const flySel = (name: string) => `[data-rail-flyout] [role="menuitem"][data-fly="${name}"]`;

/** Marks the open flyout's rows with their names, so a selector can find each. */
const markRows = () =>
  page.evaluate(() => {
    for (const el of document.querySelectorAll('[data-rail-flyout] [role="menuitem"]')) {
      el.setAttribute('data-fly', el.querySelector('.sb-fly-name')?.textContent ?? '');
    }
  });

async function centre(sel: string) {
  return page.evaluate((s) => {
    const el = document.querySelector(s);
    if (!el) throw new Error(`no ${s}`);
    const r = el.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  }, sel);
}

const lit = () =>
  page.evaluate(() =>
    [...document.querySelectorAll('[data-drop-over]')].map((e) =>
      e.getAttribute('data-drop-label'),
    ),
  );
const flyoutOpen = () => page.evaluate(() => document.querySelector('[data-rail-flyout]') !== null);

/** Moves the held pointer from `at` to `to` in steps. */
async function glide(at: { x: number; y: number }, to: { x: number; y: number }, steps = 20) {
  for (let s = 1; s <= steps; s++) {
    await page.mouse.move(at.x + ((to.x - at.x) * s) / steps, at.y + ((to.y - at.y) * s) / steps);
    await pause(16);
  }
  return to;
}

/**
 * Presses on `from`, glides onto the parent's rail tile and rests there until its flyout opens,
 * then glides right into the flyout (its head row), down to the row `row`, rests, and lets go.
 * Returns what was lit on the tile and on the row.
 */
async function dragToFlyout(from: string, parent: string, row: string) {
  let at = await centre(from);
  await page.mouse.move(at.x, at.y);
  await page.mouse.down();
  const seen: { tile: (string | null)[]; row: (string | null)[]; open: boolean } = {
    tile: [],
    row: [],
    open: false,
  };
  try {
    at = await glide(at, await centre(tileSel(parent)), 28);
    // The flyout opens on a resting pointer (150 ms), mid-drag too.
    await waitFor(
      page,
      () => document.querySelector('[data-rail-flyout]') !== null,
      undefined,
      5000,
    );
    seen.tile = await lit();
    await markRows();
    const head = await centre('[data-rail-flyout] [data-fly-head]');
    at = await glide(at, { x: head.x, y: at.y }, 10);
    at = await glide(at, await centre(flySel(row)), 12);
    await pause(400);
    seen.row = await lit();
  } finally {
    await page.mouse.up();
  }
  await pause(500);
  seen.open = await flyoutOpen();
  return seen;
}

async function memberships(itemId: string): Promise<string[]> {
  const rows = await stack.select('item_collections', {
    user_id: `eq.${seeded.user.id}`,
    item_id: `eq.${itemId}`,
  });
  return rows
    .filter((r) => r.deleted_at == null)
    .map((r) => r.collection_id as string)
    .sort();
}

test('a page card onto a leaf tile joins it', async () => {
  let at = await centre(cardSel(SHADE));
  await page.mouse.move(at.x, at.y);
  await page.mouse.down();
  let seen: (string | null)[] | undefined;
  try {
    at = await glide(at, await centre(tileSel('Office')), 28);
    await pause(400);
    seen = await lit();
  } finally {
    await page.mouse.up();
  }
  expect(seen).toEqual(['Add to Office']);
  expect(
    await poll(
      () => memberships(ids.shade),
      (m) => m.includes(ids.office),
    ),
  ).toEqual([ids.bed, ids.office].sort());
  // A real press on the toast's Undo (round 2 review: harness click() was el.click() then).
  await press(page, { selector: '.toast-stack button[data-toast-action]', text: 'Undo' });
  await poll(
    () => memberships(ids.shade),
    (m) => !m.includes(ids.office),
  );
});

test('a page card onto a flyout’s grandchild row joins it, and the menu closes', async () => {
  const seen = await dragToFlyout(cardSel(SHADE), 'Apartment', 'Sink');
  // Apartment's tile lit on the way (it is a target too), then only Sink.
  expect(seen.tile).toEqual(['Add to Apartment']);
  expect(seen.row).toEqual(['Add to Sink']);
  expect(
    await poll(
      () => memberships(ids.shade),
      (m) => m.includes(ids.sink),
    ),
  ).toEqual([ids.bed, ids.sink].sort());
  expect(await page.evaluate(() => document.body.innerText)).toContain('Added 1 item to Sink');
  expect(seen.open).toBe(false);
  expect(await lit()).toEqual([]);
});

test('a page card onto the flyout row of a collection below its page moves in', async () => {
  await page.evaluate((id) => (location.hash = `#/c/${id}`), ids.apt);
  await waitFor(page, (sel) => document.querySelector(sel) !== null, cardSel(BASKET), 30_000);
  await pause(400);
  const seen = await dragToFlyout(cardSel(BASKET), 'Apartment', 'Bedroom');
  expect(seen.row).toEqual(['Move to Bedroom']);
  expect(
    await poll(
      () => memberships(ids.basket),
      (m) => m.length === 1 && m[0] === ids.bed,
    ),
  ).toEqual([ids.bed]);
  expect(seen.open).toBe(false);
});

test('a stack member dragged out of its sheet onto a flyout row leaves the stack and joins it', async () => {
  await page.evaluate(() => (location.hash = '#/type/images'));
  const tile = `[data-stack="${pics}"] [data-item]`;
  await page.waitForSelector(tile, { timeout: 30_000 });
  const box = (await (await page.$(tile))!.boundingBox())!;
  await page.mouse.click(box.x + box.width / 2, box.y + box.height * 0.85);
  await waitFor(page, () => document.querySelector('[data-stack-sheet]') !== null, undefined);
  await pause(400);
  const seen = await dragToFlyout(
    `[data-stack-sheet] [data-member="${ids.rug}"]`,
    'Apartment',
    'Sink',
  );
  expect(seen.row).toEqual(['Add to Sink']);
  await poll(
    () => memberships(ids.rug),
    (m) => m.includes(ids.sink),
  );
  const [row] = await stack.select('items', { id: `eq.${ids.rug}` });
  expect(row.stack_id ?? null).toBeNull();
  expect(seen.open).toBe(false);
  await page.keyboard.press('Escape');
  await waitFor(page, () => document.querySelector('[data-stack-sheet]') === null, undefined);
});

test('a library card’s native drag opens the flyout and lights its row; the drop never comes headless', async () => {
  // Library cards drag with the browser's own drag and drop. Record what reaches the page.
  await page.evaluate(() => (location.hash = '#/type/images'));
  await page.evaluate(() => {
    const w = window as unknown as { seen: string[] };
    w.seen = [];
    for (const type of ['dragstart', 'dragenter', 'dragover', 'drop', 'dragend']) {
      window.addEventListener(type, () => w.seen.push(type), true);
    }
  });
  const card = `main [data-item][aria-label="Brass reading lamp"]`;
  await page.waitForSelector(card, { timeout: 30_000 });
  let at = await centre(card);
  await page.mouse.move(at.x, at.y);
  await page.mouse.down();
  let tile: (string | null)[] | undefined;
  let row: (string | null)[] | undefined;
  try {
    at = await glide(at, await centre(tileSel('Apartment')), 28);
    // dragenter comes mid-gesture: the tile's hover intent opens the flyout, as for a person.
    await waitFor(
      page,
      () => document.querySelector('[data-rail-flyout]') !== null,
      undefined,
      5000,
    );
    tile = await lit();
    await markRows();
    const head = await centre('[data-rail-flyout] [data-fly-head]');
    at = await glide(at, { x: head.x, y: at.y }, 10);
    at = await glide(at, await centre(flySel('Sink')), 12);
    await pause(400);
    row = await lit();
  } finally {
    await page.mouse.up();
  }
  await pause(1500);
  const seen = await page.evaluate(() => [
    ...new Set((window as unknown as { seen: string[] }).seen),
  ]);
  expect(tile).toEqual(['Add to Apartment']);
  expect(row).toEqual(['Add to Sink']);
  // The declared blind spot (WP-10.74): headless Firefox under WebDriver BiDi delivers dragstart,
  // dragenter and dragover for a real native drag, never drop or dragend. Native drop not run:
  // vitest:rail_flyout_drop covers the drop on the row. If a drop ever arrives, this fails; then
  // assert the membership here instead.
  expect(seen).toEqual(['dragstart', 'dragenter', 'dragover']);
  expect(await memberships(ids.lamp)).toEqual([ids.home]);
});
