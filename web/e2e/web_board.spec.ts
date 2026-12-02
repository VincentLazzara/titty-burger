// e2e:web_board (WP-10.16, ADR-0013 §3, LIB-14, TEST-35): a whiteboard on a collection page. Add a
// board from the inspector; pin a saved item from "Add from collection"; make a sticky note (a
// rectangle with a label); move the item; draw a stroke with the pen; reload: all kept, each
// element a `node` block on the server, the item still where it was moved (selecting it there
// offers to open it, and Escape closes it again); on a phone, the selection's bar stays off the
// dock (review of round 2). Real pointer and keyboard gestures (Puppeteer over WebDriver BiDi in
// Firefox), so Excalidraw's tools, the board's writes and the sync all run; under the site's CSP
// (fonts from /excalidraw-assets/, no outside images).
import { TestStack } from '@saver/extension/sync/testing/stack';
import type { Page } from 'puppeteer-core';
import { afterAll, beforeAll, expect, test } from 'vitest';
import {
  click,
  nextFrame,
  poll,
  pointerDrag,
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

const TRAM = 'Tram 28 at dusk';
const NOTE = 'Pack the sunscreen';

beforeAll(async () => {
  seeded = await seedLibrary(stack, 'web-board');
  web = await startWeb();
  page = await web.open(`#/c/${seeded.ids.trip}`);
  // A laptop-sized window: the board and the inspector side by side.
  await page.setViewport({ width: 1280, height: 1000 });
  await signIn(page, seeded.user);
  await waitFor(page, () => document.querySelector('[data-page]') !== null, undefined, 30_000);
});

afterAll(async () => {
  await web?.close();
  if (seeded) await stack.deleteUser(seeded.user.id).catch(() => undefined);
});

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** The board's canvas area on screen. */
async function stageBox() {
  await page.evaluate(() =>
    document.querySelector('[data-block-kind="board"]')?.scrollIntoView({ block: 'center' }),
  );
  await pause(200);
  return page.evaluate(() => {
    const r = document
      .querySelector('[data-block-kind="board"] .board-stage')!
      .getBoundingClientRect();
    return { x: r.left, y: r.top, w: r.width, h: r.height };
  });
}

/**
 * Presses at `from`, moves in small steps to `to`, one move a frame, and lets go. One move a frame
 * (the harness's nextFrame, as its pointerDrag): Excalidraw drops a second move in one frame, so a
 * stroke's last step could be lost (round 2, 2026-11-29, web_board_tools' drag-select).
 */
async function stroke(from: { x: number; y: number }, to: { x: number; y: number }, steps = 16) {
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  for (let i = 1; i <= steps; i++) {
    const t = i / steps;
    // A slight curve, so a pen stroke has more than two points.
    const bend = Math.sin(t * Math.PI) * 18;
    await page.mouse.move(from.x + (to.x - from.x) * t, from.y + (to.y - from.y) * t + bend);
    await nextFrame(page);
  }
  await page.mouse.up();
  await pause(250);
}

/** The board's live node rows on the server. */
const serverNodes = async () =>
  (
    await stack.select('page_blocks', {
      user_id: `eq.${seeded.user.id}`,
      collection_id: `eq.${seeded.ids.trip}`,
      kind: 'eq.node',
    })
  ).filter((r) => r.deleted_at == null) as { block_props: { el: Record<string, unknown> } }[];

const elementsOf = (rows: { block_props: { el: Record<string, unknown> } }[]) =>
  rows.map((r) => r.block_props.el);

let center = { x: 0, y: 0 };
let moved = { x: 0, y: 0 };

test('a board is added, and takes a saved item, a sticky note, a move and a pen stroke', async () => {
  await click(page, 'Insert');
  await waitFor(page, () => document.querySelector('[data-insert="board"]') !== null, undefined);
  // The board is the inspector's last entry: scroll its list to it first.
  await page.evaluate(() =>
    document.querySelector('[data-insert="board"]')?.scrollIntoView({ block: 'center' }),
  );
  await pause(200);
  await page.click('[data-insert="board"]');
  // Excalidraw loads in its own chunk, with its fonts from the site.
  await waitFor(
    page,
    () => document.querySelector('[data-block-kind="board"] .board-canvas .excalidraw') !== null,
    undefined,
    30_000,
  );
  await waitFor(
    page,
    () => document.querySelector('[data-block-kind="board"] .board-shell[data-loaded]') !== null,
    undefined,
    30_000,
  );
  const box = await stageBox();
  center = { x: box.x + box.w / 2, y: box.y + box.h / 2 };

  // A saved item, from "Add from collection": it lands in the middle of the view.
  await page.click('[data-block-kind="board"] button[aria-label="Add from collection"]');
  await waitFor(page, () => document.querySelector('.board-picker-item') !== null, undefined);
  await page.click(`.board-picker-item[aria-label="${TRAM}"]`);
  await page.keyboard.press('Escape');
  await poll(
    async () => elementsOf(await serverNodes()),
    (els) => els.some((e) => e.type === 'image'),
    30_000,
  );

  // A sticky note: a rectangle, then Enter types its label.
  await page.mouse.click(box.x + 40, box.y + box.h - 90);
  await page.keyboard.press('r');
  await stroke({ x: box.x + 60, y: box.y + 90 }, { x: box.x + 200, y: box.y + 190 }, 8);
  await page.keyboard.press('Enter');
  await pause(200);
  await page.keyboard.type(NOTE);
  await page.keyboard.press('Escape');
  await pause(300);

  // Move the item: the selection tool, then drag it from its middle.
  await page.keyboard.press('v');
  moved = { x: center.x + 140, y: center.y + 40 };
  await stroke(center, moved, 12);

  // A pen stroke.
  await page.keyboard.press('p');
  await stroke(
    { x: box.x + box.w - 260, y: box.y + box.h - 140 },
    { x: box.x + box.w - 80, y: box.y + box.h - 110 },
    20,
  );
  await page.keyboard.press('v');

  const els = elementsOf(
    await poll(
      serverNodes,
      (rows) => {
        const types = elementsOf(rows).map((e) => e.type);
        return ['image', 'rectangle', 'text', 'freedraw'].every((t) => types.includes(t));
      },
      30_000,
    ),
  );
  const image = els.find((e) => e.type === 'image')!;
  expect((image.customData as { item: string }).item).toBe(seeded.ids.tram);
  expect(image.version as number).toBeGreaterThan(1);
  const label = els.find((e) => e.type === 'text')!;
  // `text` is wrapped to the note's width; `originalText` is what was typed.
  expect(label.originalText).toBe(NOTE);
  expect(label.containerId).toBe(els.find((e) => e.type === 'rectangle')!.id);
  const pen = els.find((e) => e.type === 'freedraw')!;
  expect((pen.points as unknown[]).length).toBeGreaterThan(5);
});

test('a reload keeps every element, and the item where it was moved', async () => {
  const before = elementsOf(await serverNodes());
  await page.reload();
  await waitFor(page, () => document.querySelector('[data-page]') !== null, undefined, 30_000);
  await waitFor(
    page,
    () => document.querySelector('[data-block-kind="board"] .board-shell[data-loaded]') !== null,
    undefined,
    30_000,
  );
  const after = elementsOf(await serverNodes());
  const key = (els: Record<string, unknown>[]) =>
    els.map((e) => `${String(e.type)}:${String(e.id)}`).sort();
  expect(key(after)).toEqual(key(before));
  // The board opens at its saved view, so the item is under the point it was moved to.
  const box = await stageBox();
  const at = {
    x: box.x + box.w / 2 + (moved.x - center.x),
    y: box.y + box.h / 2 + (moved.y - center.y),
  };
  await page.mouse.click(at.x, at.y);
  // The selection's bar offers to open it.
  await waitFor(
    page,
    (title) =>
      document.querySelector('[data-board-open]')?.getAttribute('aria-label')?.includes(title) ??
      false,
    TRAM,
  );
  // It opens the item, and Escape closes it again (review of round 2, 2026-11-29: the focus
  // stayed on the board, which keeps its keys from the window, so the item's overlay never heard
  // Escape, and an arrow moved what was selected on the board behind it).
  await page.click('[data-board-open]');
  await waitFor(page, () => document.querySelector('[data-library-overlay]') !== null, undefined);
  await pause(300);
  await page.keyboard.press('Escape');
  await waitFor(page, () => document.querySelector('[data-library-overlay]') === null, undefined);
});

test('from full screen, Open steps out of it, and the item’s keys reach the item, not the board', async () => {
  // Review of round 2 (2026-11-29): leaving full screen closes the board's dialog, which gives the
  // focus back to what had it inside the board; the item opened after that must still hear its keys.
  const image = elementsOf(await serverNodes()).find((e) => e.type === 'image')!;
  await stageBox();
  await page.click('[data-block-kind="board"] .board-dock [data-tool="full"]');
  await waitFor(
    page,
    () => document.querySelector('[data-block-kind="board"] .board-shell:modal') !== null,
    undefined,
  );
  await pause(600);
  // The item's middle, where the board draws it now.
  const at = await page.evaluate((e) => {
    const board = document.querySelector('[data-block-kind="board"]')!;
    const m = /scale\(([-\d.e]+)\)\s*translate\(([-\d.e]+)px,\s*([-\d.e]+)px\)/.exec(
      board.querySelector<HTMLElement>('.board-under')!.style.transform,
    )!;
    const [zoom, sx, sy] = [Number(m[1]), Number(m[2]), Number(m[3])];
    const canvas = board.querySelector('.board-canvas')!.getBoundingClientRect();
    return {
      x: canvas.left + (Number(e.x) + Number(e.width) / 2 + sx) * zoom,
      y: canvas.top + (Number(e.y) + Number(e.height) / 2 + sy) * zoom,
    };
  }, image);
  await page.mouse.click(at.x, at.y);
  await waitFor(page, () => document.querySelector('[data-board-open]') !== null, undefined);
  await page.click('[data-board-open]');
  await waitFor(page, () => document.querySelector('[data-library-overlay]') !== null, undefined);
  await waitFor(
    page,
    () => document.querySelector('[data-block-kind="board"] .board-shell:modal') === null,
    undefined,
  );
  await pause(300);
  // An arrow is the item's (the next item), not a nudge of the picture selected on the board.
  await page.keyboard.press('ArrowRight');
  await page.keyboard.press('Escape');
  await waitFor(page, () => document.querySelector('[data-library-overlay]') === null, undefined);
  await pause(1500);
  const now = elementsOf(await serverNodes()).find((e) => e.id === image.id)!;
  expect([now.x, now.y]).toEqual([image.x, image.y]);
});

test('on a phone, the selection’s bar never stands on the dock', async () => {
  // Review of round 2 (2026-11-29, a real drag at 390 px): a board narrower than 640 px centres its
  // dock with a translate, and the bar measured the dock without it, 152 px right of where it is
  // drawn. A tall shape at the board's left got its bar below it, on the dock's Select tile.
  // Nothing over the board: the item's overlay if the test before failed to close it, and the
  // inspector the first test opened (on a phone it is a sheet over the page's foot).
  for (const sel of [
    '[data-library-overlay] button[aria-label="Close"]',
    '[data-inspector] button[aria-label="Close"]',
  ]) {
    const close = await page.$(sel);
    if (close) await close.click();
  }
  await waitFor(
    page,
    () => document.querySelector('[data-library-overlay], [data-inspector]') === null,
    undefined,
  );
  await page.setViewport({ width: 390, height: 844 });
  try {
    await waitFor(
      page,
      () =>
        document.querySelector('[data-block-kind="board"] .board-dock [data-tool="more"]') !== null,
      undefined,
    );
    await pause(600);
    const box = await stageBox();
    // The pointer into the narrower window first: a move in steps starts where it was, off it now.
    await page.mouse.move(box.x + box.w / 2, box.y + 20);
    // A rectangle from the compact dock's menu, as a person on a phone picks it.
    await page.click('[data-block-kind="board"] .board-dock [data-tool="more"]');
    await waitFor(
      page,
      () => document.querySelector('[role="menuitemradio"][data-tool="rectangle"]') !== null,
      undefined,
    );
    await page.click('[role="menuitemradio"][data-tool="rectangle"]');
    await pause(200);
    // Tall and narrow at the left: no room for the bar above it, so it goes below, by the dock.
    await pointerDrag(
      page,
      { x: box.x + 16, y: box.y + 30 },
      { x: box.x + 70, y: box.y + box.h - 80 },
    );
    await waitFor(
      page,
      () => document.querySelector('.board-sel[data-count="1"]') !== null,
      undefined,
    );
    await pause(300);
    const look = await page.evaluate(() => {
      const r = (el: Element) => {
        const b = el.getBoundingClientRect();
        return { left: b.left, top: b.top, right: b.right, bottom: b.bottom };
      };
      const dock = document.querySelector('[data-block-kind="board"] .board-dock')!;
      // What a tap at each of the dock's tiles reaches.
      const tiles = [...dock.querySelectorAll('.dock-tile')].map((t) => {
        const b = t.getBoundingClientRect();
        const hit = document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2);
        return { tile: t.getAttribute('aria-label'), dock: hit?.closest('.board-dock') === dock };
      });
      return { bar: r(document.querySelector('.board-sel')!), dock: r(dock), tiles };
    });
    const { bar, dock } = look;
    const meets =
      bar.left < dock.right &&
      dock.left < bar.right &&
      bar.top < dock.bottom &&
      dock.top < bar.bottom;
    expect({ bar, dock, meets }).toMatchObject({ meets: false });
    expect(look.tiles.length).toBeGreaterThan(4);
    expect(look.tiles.filter((t) => !t.dock)).toEqual([]);
  } finally {
    await page.setViewport({ width: 1280, height: 1000 });
  }
});
