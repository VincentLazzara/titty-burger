// e2e:web_stack_out (round 2, 2026-11-29: "a stack sheet's members can't be dragged out of the
// stack: to another place in the collection, to a sidebar collection, or onto a collection page"):
// a member dragged past the sheet's edge leaves the stack. The sheet and its scrim step aside, the
// targets behind it light as they do for a page card (the pointer-drag registry), and letting go
// takes the member out of the stack: onto a sidebar row it also joins that collection ("Add to
// Lisbon trip"), onto the grid it only leaves the stack, and over a collection page a row or card
// of a collection below the page moves it in ("Move to Bedroom"). One Undo puts back both (the
// toast's, or ⌘Z), Escape while it is out keeps it, and every change reaches the server. Every
// drag is a real pointer gesture in Firefox (Puppeteer's mouse over WebDriver BiDi): press, moves
// in steps, release. No native drag is involved: the sheet drags with pointer events.
import { TestStack } from '@saver/extension/sync/testing/stack';
import { uuid7 } from '@saver/extension/sync/hlc';
import type { Page } from 'puppeteer-core';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { placeId } from '../src/core/page/ids';
import { poll, press, signIn, startWeb, waitFor, type WebHarness } from './harness';
import { BASKET, seedTree } from './nested';
import { seedLibrary, type Seeded } from './seed';

const stack = new TestStack();
let seeded: Seeded;
let web: WebHarness;
let page: Page;
let ids: Record<string, string>;
/** A stack of three pictures in the library grid, and one of three of Apartment's own notes. */
let pics = '';
let notes = '';
const NOTES = ['Wicker tray', 'Round mirror', 'Brass hook'];
/** A stack of three of Bedroom's notes; the third is placed in Bedroom's row "Nightstand". */
let shelf = '';
const SHELF = ['Linen pillow', 'Wool throw', 'Reading lamp'];

beforeAll(async () => {
  seeded = await seedLibrary(stack, 'web-stack-out');
  ids = { ...seeded.ids, ...(await seedTree(seeded)) };
  const { account } = seeded;
  pics = uuid7();
  await account.write('stacks', pics, { origin: 'manual', name: 'Three pictures' });
  for (const [i, id] of [ids.chair, ids.plant, ids.rug].entries()) {
    await account.write('items', id, { stack_id: pics, stack_key: 'FGH'[i] });
  }
  notes = uuid7();
  await account.write('stacks', notes, { origin: 'manual', name: 'Hall things' });
  for (const [i, title] of NOTES.entries()) {
    const id = (ids[title] = uuid7());
    await account.write('items', id, { type: 'note', title });
    await account.editNote(id, `${title}.`);
    await account.addToCollection(id, ids.apt);
    await account.write('items', id, { stack_id: notes, stack_key: 'FGH'[i] });
  }
  shelf = uuid7();
  await account.write('stacks', shelf, { origin: 'manual', name: 'Bed things' });
  for (const [i, title] of SHELF.entries()) {
    const id = (ids[title] = uuid7());
    await account.write('items', id, { type: 'note', title });
    await account.editNote(id, `${title}.`);
    await account.addToCollection(id, ids.bed);
    await account.write('items', id, { stack_id: shelf, stack_key: 'FGH'[i] });
  }
  ids.nightstand = uuid7();
  await account.write('page_blocks', ids.nightstand, {
    collection_id: ids.bed,
    parent_id: null,
    kind: 'row',
    sort_key: 'V',
    block_props: { title: 'Nightstand' },
  });
  await account.write('collection_places', placeId(ids.bed, ids[SHELF[2]]), {
    collection_id: ids.bed,
    item_id: ids[SHELF[2]],
    block_id: ids.nightstand,
    sort_key: 'a',
  });
  await account.sync();
  web = await startWeb();
  page = await web.open('#/type/images');
  await page.setViewport({ width: 1280, height: 900 });
  await signIn(page, seeded.user);
});

afterAll(async () => {
  await web?.close();
  if (seeded) await stack.deleteUser(seeded.user.id).catch(() => undefined);
});

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const rowSel = (id: string) => `li[data-place="collection"]:has(> a[href="#/c/${id}"])`;
const memberSel = (id: string) => `[data-stack-sheet] [data-member="${id}"]`;

async function centre(sel: string) {
  return page.evaluate((s) => {
    const r = document.querySelector(s)!.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  }, sel);
}

/** What lights while the pointer rests: the lit targets' labels, and whether the sheet stepped aside. */
const state = () =>
  page.evaluate(() => ({
    lit: [...document.querySelectorAll('[data-drop-over]')].map((e) =>
      e.getAttribute('data-drop-label'),
    ),
    aside: document.querySelector('[data-stack-sheet]')?.hasAttribute('data-aside') ?? null,
    token: document.querySelector('.stack-token[data-lifted]') !== null,
  }));

/**
 * Presses on the member, moves in small steps to each stop (a selector, or a point) and lets go on
 * the last unless `release` is false. `atStop` runs while the pointer rests there, still held.
 */
async function drag(
  from: string,
  stops: (string | { x: number; y: number })[],
  atStop?: (i: number) => Promise<void>,
  release = true,
) {
  let at = await centre(from);
  await page.mouse.move(at.x, at.y);
  await page.mouse.down();
  for (const [i, stop] of stops.entries()) {
    const to = typeof stop === 'string' ? await centre(stop) : stop;
    const steps = 24;
    for (let s = 1; s <= steps; s++) {
      await page.mouse.move(at.x + ((to.x - at.x) * s) / steps, at.y + ((to.y - at.y) * s) / steps);
      await pause(16);
    }
    at = to;
    await pause(350);
    await atStop?.(i);
  }
  if (release) {
    await page.mouse.up();
    await pause(400);
  }
}

/** The item's stack and key, and its live collections, on the server. */
async function server(itemId: string) {
  const [row] = await stack.select('items', { id: `eq.${itemId}` });
  const links = await stack.select('item_collections', {
    user_id: `eq.${seeded.user.id}`,
    item_id: `eq.${itemId}`,
  });
  return {
    stack: (row?.stack_id as string | null) ?? null,
    key: (row?.stack_key as string | null) ?? null,
    in: links
      .filter((r) => r.deleted_at == null)
      .map((r) => r.collection_id as string)
      .sort(),
  };
}

async function openSheet(stackId: string, tile: string) {
  await page.waitForSelector(tile, { timeout: 30_000 });
  const el = (await page.$(tile))!;
  await el.scrollIntoView();
  const box = (await el.boundingBox())!;
  // A real click low on the tile, below its hover bar.
  await page.mouse.click(box.x + box.width / 2, box.y + box.height * 0.85);
  await waitFor(page, (s) => document.querySelector(`[data-stack-sheet="${s}"]`) !== null, stackId);
  await pause(400);
}

/**
 * A real press on the Undo of the toast that says `message` (a person presses the one they read;
 * an older toast with an Undo may still show). Before the review this was harness click(), which
 * then called el.click(): no pointer, so it never pressed outside the sheet's modal.
 */
async function pressUndo(message: string) {
  const nth = await page.evaluate((m) => {
    const toasts = [...document.querySelectorAll('.toast-stack > [role="status"]')];
    return toasts.findLastIndex((t) => t.textContent?.includes(m)) + 1;
  }, message);
  expect(nth, `a toast saying "${message}"`).toBeGreaterThan(0);
  await press(page, {
    selector: `.toast-stack > [role="status"]:nth-child(${nth}) button[data-toast-action]`,
    text: 'Undo',
  });
}

/** The stack's members' keys on the server, in the order given. */
const keys = async (itemIds: string[]) =>
  Promise.all(itemIds.map(async (id) => (await server(id)).key));

/** What has the focus: an item's card (its title), the sheet, or the page's body. */
const focused = () =>
  page.evaluate(() => {
    const el = document.activeElement;
    if (!el || el === document.body) return 'body';
    if (el.closest('[data-stack-sheet]')) return 'sheet';
    const card = el.closest('[data-item]');
    return card
      ? `card:${card.getAttribute('aria-label') ?? card.querySelector('[aria-label]')?.getAttribute('aria-label')}`
      : `${el.tagName.toLowerCase()}`;
  });

const members = () =>
  page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>('[data-stack-sheet] [data-member]')].map(
      (e) => e.dataset.member!,
    ),
  );

test('a member dragged onto a sidebar row leaves the stack and joins it; Undo puts both back', async () => {
  await openSheet(pics, `[data-stack="${pics}"] [data-item]`);
  expect(await members()).toEqual([ids.chair, ids.plant, ids.rug]);
  const seen: Awaited<ReturnType<typeof state>>[] = [];
  // Inside the sheet first (it reorders there, nothing steps aside), then past its left edge onto
  // the Lisbon trip row, which the sheet's scrim covered.
  const inside = await centre(memberSel(ids.rug));
  await drag(memberSel(ids.plant), [inside, rowSel(ids.trip)], async () => {
    seen.push(await state());
  });
  expect(seen[0]).toMatchObject({ aside: false, lit: [], token: false });
  expect(seen[1]).toEqual({ aside: true, lit: ['Add to Lisbon trip'], token: true });
  // Out of the stack, into Lisbon trip, on the server; the sheet is back with the other two.
  expect(
    await poll(
      () => server(ids.plant),
      (s) => s.stack === null && s.in.includes(ids.trip),
    ),
  ).toMatchObject({ stack: null, in: [ids.trip] });
  expect(await page.evaluate(() => document.body.innerText)).toContain(
    'Took 1 item out of Three pictures and added it to Lisbon trip',
  );
  expect(await state()).toEqual({ aside: false, lit: [], token: false });
  expect(await members()).toEqual([ids.chair, ids.rug]);
  // A real press on the toast's Undo: out of Lisbon trip, back in its place in the stack (its key,
  // G), and the sheet stays open (a press on the toast is no press outside the sheet).
  await pressUndo('Took 1 item out of Three pictures and added it to Lisbon trip');
  expect(
    await poll(
      () => server(ids.plant),
      (s) => s.stack === pics && s.in.length === 0,
    ),
  ).toEqual({ stack: pics, key: 'G', in: [] });
  await waitFor(
    page,
    (n) => document.querySelectorAll('[data-stack-sheet] [data-member]').length === n,
    3,
  );
  expect(await members()).toEqual([ids.chair, ids.plant, ids.rug]);
});

test('onto the grid it only leaves the stack; ⌘Z in the sheet puts it back', async () => {
  // Below the sheet, over the grid's empty foot: no collection there.
  const foot = await page.evaluate(() => {
    const r = document.querySelector('[data-stack-sheet]')!.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: Math.min(window.innerHeight - 12, r.bottom + 30) };
  });
  let during: Awaited<ReturnType<typeof state>> | null = null;
  await drag(memberSel(ids.rug), [foot], async () => {
    during = await state();
  });
  expect(during).toEqual({ aside: true, lit: [], token: true });
  expect(
    await poll(
      () => server(ids.rug),
      (s) => s.stack === null,
    ),
  ).toEqual({ stack: null, key: null, in: [] });
  expect(await page.evaluate(() => document.body.innerText)).toContain(
    'Took 1 item out of Three pictures',
  );
  // ⌘Z, a real key, with the focus in the sheet (Radix gives it to the sheet when the member goes).
  expect(await page.evaluate(() => !!document.activeElement?.closest('[data-stack-sheet]'))).toBe(
    true,
  );
  await page.keyboard.down('Meta');
  await page.keyboard.press('z');
  await page.keyboard.up('Meta');
  expect(
    await poll(
      () => server(ids.rug),
      (s) => s.stack === pics,
    ),
  ).toEqual({ stack: pics, key: 'H', in: [] });
});

test('Escape while it is out keeps it in the stack and writes nothing', async () => {
  let during: Awaited<ReturnType<typeof state>> | null = null;
  let after: Awaited<ReturnType<typeof state>> | null = null;
  await drag(
    memberSel(ids.chair),
    [rowSel(ids.trip)],
    async () => {
      during = await state();
      await page.keyboard.press('Escape');
      await pause(300);
      after = await state();
    },
    false,
  );
  await page.mouse.up();
  await pause(1200);
  expect(during).toEqual({ aside: true, lit: ['Add to Lisbon trip'], token: true });
  expect(after).toEqual({ aside: false, lit: [], token: false });
  expect(await server(ids.chair)).toEqual({ stack: pics, key: 'F', in: [ids.kitchen] });
  // The sheet stays open with all three.
  expect(await members()).toEqual([ids.chair, ids.plant, ids.rug]);
  await page.keyboard.press('Escape');
  await waitFor(page, () => document.querySelector('[data-stack-sheet]') === null, undefined);
});

test('⌘Z after the toast’s Undo undoes the reorder before it, at the first press', async () => {
  await openSheet(pics, `[data-stack="${pics}"] [data-item]`);
  const all = [ids.chair, ids.plant, ids.rug];
  expect(await keys(all)).toEqual(['F', 'G', 'H']);
  // A reorder inside the sheet: the chair onto the rug's place.
  await drag(memberSel(ids.chair), [memberSel(ids.rug)]);
  const moved = await poll(
    () => keys(all),
    (k) => k[0] !== 'F',
  );
  expect(moved[0]).not.toBe('F');
  // The plant out onto the grid's foot, then a real press on its toast's Undo: back in the stack.
  const foot = await page.evaluate(() => {
    const r = document.querySelector('[data-stack-sheet]')!.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: Math.min(window.innerHeight - 4, r.bottom + 40) };
  });
  await drag(memberSel(ids.plant), [foot]);
  expect(
    await poll(
      () => server(ids.plant),
      (x) => x.stack === null,
    ),
  ).toMatchObject({ stack: null });
  await pressUndo('Took 1 item out of Three pictures');
  expect(
    await poll(
      () => server(ids.plant),
      (x) => x.stack === pics,
    ),
  ).toMatchObject({ stack: pics, key: 'G' });
  // The sheet stayed open and kept the focus; the first real ⌘Z undoes the reorder (before the
  // review it spent itself on the step the toast had taken, and a second ⌘Z was needed).
  expect(await page.$('[data-stack-sheet]')).not.toBeNull();
  expect(await focused()).toBe('sheet');
  await page.keyboard.down('Meta');
  await page.keyboard.press('z');
  await page.keyboard.up('Meta');
  expect(
    await poll(
      () => keys(all),
      (k) => k.join() === 'F,G,H',
      8000,
    ),
  ).toEqual(['F', 'G', 'H']);
});

test('a member that crosses the sheet’s edge and comes back is a reorder again', async () => {
  // The sheet is still open from the test before.
  await waitFor(page, () => document.querySelector('[data-stack-sheet]') !== null, undefined);
  const box = await page.evaluate(() => {
    const r = document.querySelector('[data-stack-sheet]')!.getBoundingClientRect();
    return { x: r.left + r.width / 2, top: r.top, bottom: r.bottom, mid: (r.top + r.bottom) / 2 };
  });
  const seen: Awaited<ReturnType<typeof state>>[] = [];
  const below = {
    x: box.x,
    y: Math.min(await page.evaluate(() => innerHeight - 4), box.bottom + 40),
  };
  await drag(
    memberSel(ids.plant),
    [below, { x: box.x, y: box.mid }],
    async () => void seen.push(await state()),
  );
  // Out past the edge (the sheet stepped aside), then back over it: the reorder again, nothing lit.
  expect(seen[0]).toMatchObject({ aside: true, token: true });
  expect(seen[1]).toEqual({ aside: false, lit: [], token: false });
  await pause(800);
  expect((await server(ids.plant)).stack).toBe(pics);
  expect(await members()).toHaveLength(3);
  await page.keyboard.press('Escape');
  await waitFor(page, () => document.querySelector('[data-stack-sheet]') === null, undefined);
});

test('over a collection page, a row or card of a collection below it takes the member in', async () => {
  await page.evaluate((id) => (location.hash = `#/c/${id}`), ids.apt);
  await page.waitForSelector(`[data-page] [data-stack="${notes}"] [data-item]`, {
    timeout: 30_000,
  });
  await pause(400);
  await openSheet(notes, `[data-page] [data-stack="${notes}"] [data-item]`);
  const [tray, mirror] = [ids[NOTES[0]], ids[NOTES[1]]];
  // A sidebar row of a child of the page: the page's own item moves in ("Move to Bedroom").
  let label: string | null = null;
  await drag(memberSel(tray), [rowSel(ids.bed)], async () => {
    label = (await state()).lit[0] ?? null;
  });
  expect(label).toBe('Move to Bedroom');
  expect(
    await poll(
      () => server(tray),
      (s) => s.stack === null && s.in.length === 1 && s.in[0] === ids.bed,
    ),
  ).toMatchObject({ stack: null, in: [ids.bed] });
  expect(await page.evaluate(() => document.body.innerText)).toContain(
    'Took 1 item out of Hall things and moved it to Bedroom',
  );
  // Onto the page itself: Bathroom's card in the children's strip, behind the sheet.
  const card = `[data-children-strip] [data-collection-card="${ids.bath}"]`;
  await page.evaluate((s) => document.querySelector(s)?.scrollIntoView({ block: 'center' }), card);
  await pause(300);
  label = null;
  await drag(memberSel(mirror), [card], async () => {
    label = (await state()).lit[0] ?? null;
  });
  expect(label).toBe('Move to Bathroom');
  // Two left of three: the stack went (R-26); the sheet closed, Apartment's own items show.
  expect(
    await poll(
      () => server(mirror),
      (s) => s.stack === null && s.in.length === 1 && s.in[0] === ids.bath,
    ),
  ).toMatchObject({ stack: null, in: [ids.bath] });
  await waitFor(page, () => document.querySelector('[data-stack-sheet]') === null, undefined);
  // The focus goes to the member left, on its own now, not to the page (round 2 review).
  expect(await poll(focused, (f) => f === `card:${NOTES[2]}`, 5000)).toBe(`card:${NOTES[2]}`);
  // Its Undo makes the stack again, with the mirror back in Apartment.
  await pressUndo('Took 1 item out of Hall things and moved it to Bathroom');
  expect(
    await poll(
      () => server(mirror),
      (s) => s.stack !== null && s.in.length === 1 && s.in[0] === ids.apt,
    ),
  ).toMatchObject({ in: [ids.apt] });
  expect((await server(ids[NOTES[2]])).stack).toBe((await server(mirror)).stack);
  expect(
    await page.$(`[data-page] [data-cell] [data-item][aria-label="${BASKET}"]`),
  ).not.toBeNull();
});

test('a stack’s cell on a page, dropped on a sidebar row, takes every member there', async () => {
  // The stack made again by that Undo: the mirror and the hook, one cell in "Everything else".
  const [mirror, hook] = [ids[NOTES[1]], ids[NOTES[2]]];
  const again = (await server(mirror)).stack!;
  const cell = `[data-page] [data-cell][data-stack="${again}"]`;
  await page.waitForSelector(cell, { timeout: 30_000 });
  await page.evaluate((s) => document.querySelector(s)?.scrollIntoView({ block: 'center' }), cell);
  await pause(300);
  let label: string | null = null;
  await drag(cell, [rowSel(ids.office)], async () => {
    label = (await state()).lit[0] ?? null;
  });
  expect(label).toBe('Add to Office');
  // Both members join Office (as the library's stack tile does); they stay Apartment's and stacked.
  for (const id of [mirror, hook]) {
    expect(
      await poll(
        () => server(id),
        (s) => s.in.includes(ids.office),
      ),
    ).toMatchObject({ stack: again, in: [ids.apt, ids.office].sort() });
  }
  expect(await page.evaluate(() => document.body.innerText)).toContain('Added 2 items to Office');
});

test('a stack’s cell takes only the members it stands for: one placed in a row stays', async () => {
  // Bedroom's page: two of "Bed things" in "Everything else" (one cell, its count 2), the third in
  // the row "Nightstand", drawn there as its own card (R-25). The cell said 2 and took 3 before the
  // review.
  await page.evaluate((id) => (location.hash = `#/c/${id}`), ids.bed);
  const cell = `[data-page] [data-cell][data-stack="${shelf}"]`;
  await page.waitForSelector(cell, { timeout: 30_000 });
  await page.evaluate((s) => document.querySelector(s)?.scrollIntoView({ block: 'center' }), cell);
  await pause(400);
  expect(
    await page.evaluate((s) => document.querySelector(s)?.getAttribute('data-count'), cell),
  ).toBe('2');
  expect(
    await page.$(`[data-page] [data-cell]:not([data-stack]) [data-item][aria-label="${SHELF[2]}"]`),
  ).not.toBeNull();
  let label: string | null = null;
  let heard = '';
  await drag(cell, [rowSel(ids.office)], async () => {
    label = (await state()).lit[0] ?? null;
    heard = await page.evaluate(
      () => document.querySelector('[data-drag-live]')?.textContent ?? '',
    );
  });
  expect(label).toBe('Add to Office');
  expect(heard).toBe('Over Office. Let go to add 2 items.');
  for (const title of SHELF.slice(0, 2)) {
    expect(
      await poll(
        () => server(ids[title]),
        (x) => x.in.includes(ids.office),
      ),
    ).toMatchObject({ stack: shelf, in: [ids.bed, ids.office].sort() });
  }
  await pause(800);
  expect(await server(ids[SHELF[2]])).toMatchObject({ stack: shelf, in: [ids.bed] });
  expect(await page.evaluate(() => document.body.innerText)).toContain('Added 2 items to Office');
});

test('Remove from stack by keyboard on a stack of two: the focus goes to the member left', async () => {
  // Apartment's stack of two made again by an Undo above (the mirror and the hook).
  const [mirror, hook] = [ids[NOTES[1]], ids[NOTES[2]]];
  const two = (await server(mirror)).stack!;
  expect((await server(hook)).stack).toBe(two);
  await page.evaluate((id) => (location.hash = `#/c/${id}`), ids.apt);
  const tile = `[data-page] [data-stack="${two}"] [data-item]`;
  await page.waitForSelector(tile, { timeout: 30_000 });
  await page.evaluate((s) => document.querySelector(s)?.scrollIntoView({ block: 'center' }), tile);
  await pause(400);
  await openSheet(two, tile);
  // Real Tabs to the first member's corner button, then Return.
  let on = '';
  for (let i = 0; i < 20 && on !== 'Remove from stack'; i++) {
    await page.keyboard.press('Tab');
    on = await page.evaluate(() => document.activeElement?.getAttribute('aria-label') ?? '');
  }
  expect(on).toBe('Remove from stack');
  const first = await page.evaluate(
    () => document.activeElement?.closest<HTMLElement>('[data-member]')?.dataset.member ?? '',
  );
  const left = first === mirror ? NOTES[2] : NOTES[1];
  await page.keyboard.press('Enter');
  // The stack went (R-26): the sheet closes, and the focus is on the member left, not the page.
  await waitFor(page, () => document.querySelector('[data-stack-sheet]') === null, undefined);
  expect(await poll(focused, (f) => f === `card:${left}`, 5000)).toBe(`card:${left}`);
  expect(
    await poll(
      () => server(first),
      (x) => x.stack === null,
    ),
  ).toMatchObject({ stack: null });
});
