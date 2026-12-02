// e2e:web_page_drag (R-28; user, 2026-11-29: "can't drag from organization to any other
// folder/grouping"): a collection page's cards drag with dnd-kit (pointer events), the sidebar's
// collection rows take the library's native drags; the page now hands its drags to them. A card
// dragged from a page onto a nested sidebar row lights the row ("Add to Sink") and joins that
// collection, staying where it was, with Undo; passing over Home lights nothing. A selection
// dropped on a row of a collection below the page moves into it ("Move to Bedroom"), as a drop
// on the subcollection's card does; and a card dropped on that card moves too, in the children's
// strip or as a collection card block (ADR-0018 §4), which took no page drags before. Undo after
// a move puts the items back in their named row, in their order; Escape mid-hover lets the row go
// and writes nothing (review, 2026-11-29). Every drag is a real pointer gesture (Puppeteer's
// mouse over WebDriver BiDi in Firefox): press, many moves, release, so dnd-kit's sensors, the
// hit test and the drop all run. Selections are real ⌘-clicks (round 2). With ⌥ held a card drags
// natively instead, carrying its link for another app (round 2: "a page card dragged out of the
// browser onto another app carries no link"); the drop into another app is not run (headless
// Firefox never finishes a native drop, and WebDriver can't drop into another app).
import { uuid7 } from '@saver/extension/sync/hlc';
import { TestStack } from '@saver/extension/sync/testing/stack';
import type { Page } from 'puppeteer-core';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { placeId } from '../src/core/page/ids';
import {
  hover,
  nextFrame,
  poll,
  press,
  signIn,
  startWeb,
  waitFor,
  type WebHarness,
} from './harness';
import { BASKET, SHADE, seedTree, TOWELS } from './nested';
import { seedLibrary, type Seeded } from './seed';

const stack = new TestStack();
let seeded: Seeded;
let web: WebHarness | undefined;
let page: Page;
let ids: Record<string, string>;

const TRAY = 'Wicker tray';
const MIRROR = 'Round mirror';
const GUIDE = 'Linen care guide';
/** Office's own note, on a page with a whiteboard above it. */
const LAMP = 'Desk lamp';
/** Apartment's row "Shelf", in this order. */
const SHELF = ['Brass candle', 'Mantel clock', 'Glass vase'];

beforeAll(async () => {
  seeded = await seedLibrary(stack, 'web-page-drag');
  ids = await seedTree(seeded);
  // Two more of Apartment's own items: a selection to drag, and one for the card drop.
  for (const [ref, title] of [
    ['tray', TRAY],
    ['mirror', MIRROR],
  ] as const) {
    ids[ref] = uuid7();
    await seeded.account.write('items', ids[ref], { type: 'note', title });
    await seeded.account.editNote(ids[ref], `${title}.`);
    await seeded.account.addToCollection(ids[ref], ids.apt);
  }
  // A link in Bedroom, for the ⌥-drag out of the browser.
  ids.guide = uuid7();
  await seeded.account.write('items', ids.guide, {
    type: 'bookmark',
    title: GUIDE,
    source_url: 'https://linen.example/guide',
    source_domain: 'linen.example',
  });
  await seeded.account.addToCollection(ids.guide, ids.bed);
  // Apartment's named row "Shelf" with three of its own items, in order.
  ids.shelf = uuid7();
  await seeded.account.write('page_blocks', ids.shelf, {
    collection_id: ids.apt,
    parent_id: null,
    kind: 'row',
    sort_key: 'V',
    block_props: { title: 'Shelf' },
  });
  for (const [i, title] of SHELF.entries()) {
    const id = (ids[title] = uuid7());
    await seeded.account.write('items', id, { type: 'note', title });
    await seeded.account.editNote(id, `${title}.`);
    await seeded.account.addToCollection(id, ids.apt);
    await seeded.account.write('collection_places', placeId(ids.apt, id), {
      collection_id: ids.apt,
      item_id: id,
      block_id: ids.shelf,
      sort_key: 'abc'[i],
    });
  }
  // Office's page: a whiteboard, and under it one of Office's notes (round 2 review: no spec
  // dragged a page card onto a board).
  ids.board = uuid7();
  await seeded.account.write('page_blocks', ids.board, {
    collection_id: ids.office,
    parent_id: null,
    kind: 'board',
    sort_key: 'V',
    block_props: { title: 'Desk plan', height: 340 },
  });
  ids.lamp = uuid7();
  await seeded.account.write('items', ids.lamp, { type: 'note', title: LAMP });
  await seeded.account.editNote(ids.lamp, `${LAMP}.`);
  await seeded.account.addToCollection(ids.lamp, ids.office);
  // Bathroom's page shows Sink as a collection card block, not in the children's strip.
  await seeded.account.write('page_blocks', uuid7(), {
    collection_id: ids.bath,
    parent_id: null,
    kind: 'collection',
    sort_key: 'V',
    block_props: { collection_id: ids.sink, size: 'm' },
  });
  await seeded.account.sync();
  web = await startWeb();
  page = await web.open(`#/c/${ids.bed}`);
  await page.setViewport({ width: 1280, height: 1000 });
  await signIn(page, seeded.user);
  await waitFor(page, (sel) => document.querySelector(sel) !== null, cardSel(SHADE), 30_000);
});

afterAll(async () => {
  await web?.close();
  if (seeded) await stack.deleteUser(seeded.user.id).catch(() => undefined);
});

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** A card on the page, by its title. */
const cardSel = (title: string) => `[data-page] [data-cell] [data-item][aria-label="${title}"]`;
/** A collection's row in the sidebar (the drop target is its list entry). */
const rowSel = (id: string) => `li[data-place="collection"]:has(> a[href="#/c/${id}"])`;

/** The centre of an element as it is now on screen. */
async function centre(sel: string) {
  const box = await page.evaluate((s) => {
    const r = document.querySelector(s)!.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  }, sel);
  return box;
}

/** What the drop targets say while the pointer rests: the lit ones and their labels. */
const lit = () =>
  page.evaluate(() =>
    [...document.querySelectorAll('[data-drop-over]')].map((e) => ({
      place: e.getAttribute('data-place') ?? e.getAttribute('data-collection-card'),
      label: e.getAttribute('data-drop-label'),
    })),
  );

/**
 * Presses on the card, moves in small steps through each stop (a selector) and lets go on the
 * last. `atStop` runs while the pointer rests on each stop, the drag still held.
 */
async function drag(
  from: string,
  stops: string[],
  atStop?: (stop: string) => Promise<void>,
  scroll = true,
) {
  if (scroll) {
    await page.evaluate(
      (s) => document.querySelector(s)?.scrollIntoView({ block: 'center' }),
      from,
    );
  }
  await pause(200);
  let at = await centre(from);
  await page.mouse.move(at.x, at.y);
  await page.mouse.down();
  try {
    for (const stop of stops) {
      const to = await centre(stop);
      const steps = 24;
      for (let i = 1; i <= steps; i++) {
        await page.mouse.move(
          at.x + ((to.x - at.x) * i) / steps,
          at.y + ((to.y - at.y) * i) / steps,
        );
        await pause(16);
      }
      at = to;
      await waitFor(page, () => document.querySelector('[data-lifted]') !== null, undefined);
      await pause(250);
      await atStop?.(stop);
    }
  } finally {
    await page.mouse.up();
  }
  await pause(400);
}

/** A real press on the newest toast's Undo (harness click() would take the oldest toast's). */
async function pressUndo() {
  const nth = await page.evaluate(
    () => document.querySelectorAll('.toast-stack > [role="status"]').length,
  );
  await press(page, {
    selector: `.toast-stack > [role="status"]:nth-child(${nth}) button[data-toast-action]`,
    text: 'Undo',
  });
}

/** The live collection ids an item belongs to, on the server. */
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

/** The titles of the cards in a container (a row's block id, or `rest`), in order. */
const titlesIn = (container: string) =>
  page.evaluate(
    (c) =>
      [...document.querySelectorAll(`[data-container="${c}"] [data-cell] [data-item]`)].map((e) =>
        e.getAttribute('aria-label'),
      ),
    container,
  );
const restTitles = () => titlesIn('rest');

/** Selects exactly these cards (Escape lets go of any selection, then a real ⌘-click each: R-24). */
async function select(titles: string[]) {
  await page.keyboard.press('Escape');
  await waitFor(
    page,
    () => document.querySelectorAll('[data-page] [data-item][aria-selected="true"]').length === 0,
    undefined,
  );
  for (const title of titles) {
    await page.evaluate(
      (s) => document.querySelector(s)!.scrollIntoView({ block: 'center' }),
      cardSel(title),
    );
    await pause(150);
    await page.keyboard.down('Meta');
    try {
      await press(page, cardSel(title));
    } finally {
      await page.keyboard.up('Meta');
    }
    await pause(100);
  }
  await waitFor(
    page,
    (n) => document.querySelectorAll('[data-page] [data-item][aria-selected="true"]').length === n,
    titles.length,
  );
}

test('a page card dropped on a nested sidebar row joins it, passing over Home lights nothing', async () => {
  const seen: Record<string, { place: string | null; label: string | null }[]> = {};
  await drag(cardSel(SHADE), ['li[data-place="home"]', rowSel(ids.sink)], async (stop) => {
    seen[stop] = await lit();
  });
  // Home took nothing; Sink (Apartment > Bathroom > Sink) lit with what a drop does.
  expect(seen['li[data-place="home"]']).toEqual([]);
  expect(seen[rowSel(ids.sink)]).toEqual([{ place: 'collection', label: 'Add to Sink' }]);
  // Added (R-28: a drop adds), so it is still Bedroom's, and the row let go of its light.
  expect(
    await poll(
      () => memberships(ids.shade),
      (m) => m.includes(ids.sink),
    ),
  ).toEqual([ids.bed, ids.sink].sort());
  expect(await lit()).toEqual([]);
  expect(await page.evaluate(() => document.body.innerText)).toContain('Added 1 item to Sink');
  expect(await page.$(cardSel(SHADE))).not.toBeNull();
  // Undo takes it out of Sink only (a real press on the toast's Undo: round 2 review).
  await pressUndo();
  expect(
    await poll(
      () => memberships(ids.shade),
      (m) => !m.includes(ids.sink),
    ),
  ).toEqual([ids.bed]);
});

test('Escape mid-hover lets the row go and writes nothing', async () => {
  let held: Awaited<ReturnType<typeof lit>> = [];
  let after: Awaited<ReturnType<typeof lit>> = [{ place: '?', label: null }];
  await drag(cardSel(SHADE), [rowSel(ids.sink)], async () => {
    held = await lit();
    await page.keyboard.press('Escape');
    await pause(250);
    after = await lit();
  });
  expect(held).toEqual([{ place: 'collection', label: 'Add to Sink' }]);
  expect(after).toEqual([]);
  await pause(1500);
  expect(await memberships(ids.shade)).toEqual([ids.bed]);
});

test('a selection dropped on the row of a collection below the page moves into it', async () => {
  await page.evaluate((id) => (location.hash = `#/c/${id}`), ids.apt);
  await waitFor(page, (sel) => document.querySelector(sel) !== null, cardSel(TRAY), 30_000);
  await pause(400);
  await select([TRAY, BASKET]);
  let label: string | null = null;
  await drag(cardSel(TRAY), [rowSel(ids.bed)], async () => {
    label = (await lit()).find((l) => l.place === 'collection')?.label ?? null;
  });
  expect(label).toBe('Move to Bedroom');
  await poll(restTitles, (r) => !r.includes(TRAY) && !r.includes(BASKET));
  // Into Bedroom, out of Apartment (synced to the server).
  for (const id of [ids.tray, ids.basket]) {
    expect(
      await poll(
        () => memberships(id),
        (m) => m.length === 1 && m[0] === ids.bed,
      ),
    ).toEqual([ids.bed]);
  }
  expect(await page.evaluate(() => document.body.innerText)).toContain('Moved 2 items to Bedroom');
});

test('Undo after a move puts the items back in their row, in their order', async () => {
  const [candle, clock, vase] = SHELF;
  expect(
    await poll(
      () => titlesIn(ids.shelf),
      (t) => t.length === 3,
    ),
  ).toEqual(SHELF);
  await select([candle, vase]);
  await drag(cardSel(candle), [rowSel(ids.bed)]);
  expect(
    await poll(
      () => titlesIn(ids.shelf),
      (t) => t.length === 1,
    ),
  ).toEqual([clock]);
  expect(
    await poll(
      () => memberships(ids[vase]),
      (m) => m.length === 1 && m[0] === ids.bed,
      45_000,
    ),
  ).toEqual([ids.bed]);
  await pressUndo();
  // Back in Shelf, first and last again, and Apartment's members (synced) once more.
  expect(
    await poll(
      () => titlesIn(ids.shelf),
      (t) => t.length === 3,
    ),
  ).toEqual(SHELF);
  for (const title of [candle, vase]) {
    expect(
      await poll(
        () => memberships(ids[title]),
        (m) => m.length === 1 && m[0] === ids.apt,
        // The two writes of the Undo reach the server on the next pushes.
        45_000,
      ),
    ).toEqual([ids.apt]);
  }
});

test('a page card dropped on a subcollection’s card moves into it', async () => {
  const to = `[data-children-strip] [data-collection-card="${ids.bath}"]`;
  // The strip and the card on one screen (Shelf's row sits between them).
  await page.setViewport({ width: 1280, height: 1600 });
  await page.evaluate(() => window.scrollTo(0, 0));
  await pause(300);
  let label: string | null = null;
  await drag(
    cardSel(MIRROR),
    [to],
    async () => {
      label = await page.evaluate(
        (s) => document.querySelector(s)?.getAttribute('data-drop-label') ?? null,
        to,
      );
    },
    false,
  );
  await page.setViewport({ width: 1280, height: 1000 });
  expect(label).toBe('Move to Bathroom');
  await poll(restTitles, (r) => !r.includes(MIRROR));
  expect(
    await poll(
      () => memberships(ids.mirror),
      (m) => m.length === 1 && m[0] === ids.bath,
    ),
  ).toEqual([ids.bath]);
});

test('a page card dropped on a collection card block moves into it', async () => {
  await page.evaluate((id) => (location.hash = `#/c/${id}`), ids.bath);
  await waitFor(page, (sel) => document.querySelector(sel) !== null, cardSel(TOWELS), 30_000);
  await pause(400);
  const to = `[data-block-kind="collection"] [data-collection-card="${ids.sink}"]`;
  let label: string | null = null;
  await drag(cardSel(TOWELS), [to], async () => {
    label = await page.evaluate(
      (s) => document.querySelector(s)?.getAttribute('data-drop-label') ?? null,
      to,
    );
  });
  expect(label).toBe('Move to Sink');
  expect(
    await poll(
      () => memberships(ids.towels),
      (m) => m.length === 1 && m[0] === ids.sink,
    ),
  ).toEqual([ids.sink]);
  expect(await page.evaluate(() => document.body.innerText)).toContain('Moved 1 item to Sink');
});

test('⌥-drag: a page card starts the browser’s own drag, carrying its link (drop not run)', async () => {
  await page.evaluate((id) => (location.hash = `#/c/${id}`), ids.bed);
  await waitFor(page, (sel) => document.querySelector(sel) !== null, cardSel(GUIDE), 30_000);
  await pause(400);
  // Record what the browser's drag carries as it starts (a listener reads; nothing is built).
  await page.evaluate(() => {
    const w = window as unknown as { started: unknown[] };
    w.started = [];
    window.addEventListener(
      'dragstart',
      (e) => {
        const dt = e.dataTransfer!;
        w.started.push({
          types: [...dt.types].filter((t) => !t.startsWith('application/x-moz')).sort(),
          uri: dt.getData('text/uri-list'),
          items: dt.getData('application/x-saver-items'),
        });
      },
      { capture: false },
    );
  });
  const started = () => page.evaluate(() => (window as unknown as { started: unknown[] }).started);
  const from = await centre(cardSel(GUIDE));
  /** Presses on the card and moves in steps to `to`; true when dnd-kit lifted the card. */
  const gesture = async (to: { x: number; y: number }, alt: boolean) => {
    if (alt) await page.keyboard.down('Alt');
    try {
      await page.mouse.move(from.x, from.y, { steps: 6 });
      await page.mouse.down();
      for (let i = 1; i <= 16; i++) {
        await page.mouse.move(
          from.x + ((to.x - from.x) * i) / 16,
          from.y + ((to.y - from.y) * i) / 16,
        );
        await pause(16);
      }
      await pause(300);
      const lifted = await page.evaluate(() => document.querySelector('[data-lifted]') !== null);
      // A plain drag is let go with Escape: nothing to write.
      if (!alt) await page.keyboard.press('Escape');
      return lifted;
    } finally {
      await page.mouse.up();
      if (alt) await page.keyboard.up('Alt');
      await pause(400);
    }
  };
  // Without ⌥ the card is dnd-kit's: it lifts, and the browser's own drag never starts.
  expect(await gesture({ x: from.x + 90, y: from.y + 40 }, false)).toBe(true);
  expect(await started()).toEqual([]);
  // With ⌥: no lift; the browser's drag starts with the ids (for a sidebar row's native drop) and
  // the link (for another app). Here it would end on Office's row; that drop is not run headless.
  expect(await gesture(await centre(rowSel(ids.office)), true)).toBe(false);
  expect(await started()).toEqual([
    {
      types: ['application/x-saver-items', 'text/plain', 'text/uri-list'],
      uri: 'https://linen.example/guide',
      items: JSON.stringify({ ids: [ids.guide] }),
    },
  ]);
  expect(await memberships(ids.guide)).toEqual([ids.bed]);
});

/** The whiteboard's live elements on the server, on Office's page. */
const boardNodes = async () =>
  (
    await stack.select('page_blocks', {
      user_id: `eq.${seeded.user.id}`,
      collection_id: `eq.${ids.office}`,
      kind: 'eq.node',
    })
  ).filter((r) => r.deleted_at == null);

test('a page card dropped on a whiteboard on its page adds it there once', async () => {
  // Round 2 let the drag layer pass the pointer through, so the board's canvas now hears a page
  // drag's moves; the drop must still add the card once, and nothing else (round 2 review).
  await page.evaluate((id) => (location.hash = `#/c/${id}`), ids.office);
  await waitFor(
    page,
    () => document.querySelector('[data-block-kind="board"] .board-shell[data-loaded]') !== null,
    undefined,
    30_000,
  );
  await waitFor(page, (sel) => document.querySelector(sel) !== null, cardSel(LAMP), 30_000);
  await page.evaluate(
    (s) => document.querySelector(s)?.scrollIntoView({ block: 'center' }),
    '[data-block-kind="board"]',
  );
  await pause(500);
  expect(await boardNodes()).toEqual([]);
  const from = await page.evaluate((s) => {
    const r = document.querySelector(s)!.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height * 0.75 };
  }, cardSel(LAMP));
  const to = await centre('[data-block-kind="board"] .board-stage');
  let during: { drop: string | null; cursor: string } | undefined;
  await page.mouse.move(from.x, from.y, { steps: 6 });
  await page.mouse.down();
  try {
    for (let i = 1; i <= 30; i++) {
      await page.mouse.move(
        from.x + ((to.x - from.x) * i) / 30,
        from.y + ((to.y - from.y) * i) / 30,
      );
      await nextFrame(page);
    }
    await pause(400);
    during = await page.evaluate((p) => {
      const under = document.elementFromPoint(p.x, p.y)!;
      return {
        drop:
          document
            .querySelector('[data-block-kind="board"] .board-shell')
            ?.getAttribute('data-drop') ?? null,
        cursor: getComputedStyle(under).cursor,
      };
    }, to);
  } finally {
    await page.mouse.up();
  }
  // The board said it would take it, and the cursor stayed a grab over its canvas.
  expect(during).toEqual({ drop: 'over', cursor: 'grabbing' });
  expect((await poll(boardNodes, (n) => n.length > 0, 30_000)).length).toBe(1);
  await pause(1500);
  expect(await boardNodes()).toHaveLength(1);
  // Still Office's, where it was: a board shows the card, it doesn't move it.
  expect(await memberships(ids.lamp)).toEqual([ids.office]);
  await page.mouse.click(5, 400);
  await pause(300);
});

test('a block moved by its handle keeps the grab cursor, over text too', async () => {
  // The cursor came from the drag layer, which takes no pointer since round 2: it comes from the
  // page's root now, for a block's drag as for a card's (round 2 review).
  const handle = '.page-block[data-kind="board"] > .page-block-gutter .page-handle';
  const at = await hover(page, { selector: handle });
  await page.mouse.down();
  let during: { root: boolean; cursor: string } | undefined;
  try {
    for (let i = 1; i <= 20; i++) {
      await page.mouse.move(at.x + i * 2, at.y + i * 12);
      await nextFrame(page);
    }
    await pause(300);
    during = await page.evaluate(
      (p) => ({
        root: document.documentElement.hasAttribute('data-card-drag'),
        cursor: getComputedStyle(document.elementFromPoint(p.x, p.y)!).cursor,
      }),
      { x: at.x + 40, y: at.y + 240 },
    );
    await page.keyboard.press('Escape');
  } finally {
    await page.mouse.up();
  }
  expect(during).toEqual({ root: true, cursor: 'grabbing' });
  await pause(300);
  expect(await page.evaluate(() => document.documentElement.hasAttribute('data-card-drag'))).toBe(
    false,
  );
});
