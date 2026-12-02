// e2e:web_board_tools (the user, 2026-11-29, after first real use: "Whiteboard UI needs lots of
// work", three toolbars, "Cant drag select item", text editing "atrocious", "Needs columns. Notes.
// Make it like milanote", grouping in a glass cell, "Needs expandable height"). A whiteboard is
// used the way the user used it, with real pointer and keyboard gestures (Puppeteer over WebDriver
// BiDi in Firefox) on a board of its own: it has one toolbar (the dock at the bottom right) and
// none of Excalidraw's chrome; a note is placed and typed into, wraps at its width and is stored
// as a card with its text bound; three texts are drag-selected from empty canvas and get one size
// and one font together from the selection's bar, and shift-click adds to a selection; Group puts
// them in a glass cell that moves as one, and ⇧⌘G takes it away; a column takes a note dropped
// into it and stacks it; the board's height is dragged from its handle and kept in its props; the
// selection's bar never covers the board's title (round 2); a press lands true after what is above
// the board grew with no scroll (round 2), and on a board that mounted on a page shorter than the
// window, after the page scrolls. A drag moves the pointer once a frame, as the browser hands a
// person's moves over (round 2: Excalidraw drops a second move in one frame). Every result is read
// back from the server's rows, not from what the page shows.
import { TestStack } from '@saver/extension/sync/testing/stack';
import type { Page } from 'puppeteer-core';
import { afterAll, beforeAll, expect, test } from 'vitest';
import {
  click,
  moveTo,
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

beforeAll(async () => {
  seeded = await seedLibrary(stack, 'web-board-tools');
  // The async clipboard without a prompt (test builds only), so a test can fill it and paste.
  web = await startWeb({
    prefs: {
      'dom.events.testing.asyncClipboard': true,
      'dom.events.asyncClipboard.clipboardItem': true,
    },
  });
  page = await web.open(`#/c/${seeded.ids.trip}`);
  await page.setViewport({ width: 1440, height: 1000 });
  await signIn(page, seeded.user);
  await waitFor(page, () => document.querySelector('[data-page]') !== null, undefined, 30_000);
  // The build and the seed take a while on a busy machine.
}, 300_000);

/** A board, from the inspector. */
async function addBoard() {
  await click(page, 'Insert');
  await waitFor(page, () => document.querySelector('[data-insert="board"]') !== null, undefined);
  await page.evaluate(() =>
    document.querySelector('[data-insert="board"]')?.scrollIntoView({ block: 'center' }),
  );
  await pause(200);
  await page.click('[data-insert="board"]');
  await waitFor(
    page,
    () => document.querySelector('[data-block-kind="board"] .board-shell[data-loaded]') !== null,
    undefined,
    30_000,
  );
  // The inspector closed, so the board has the page's width.
  await page.keyboard.press('Escape');
  await page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>('button[aria-label="Close"]')]
      .find((b) => b.getBoundingClientRect().width > 0)
      ?.click(),
  );
  await pause(500);
}

afterAll(async () => {
  await web?.close();
  if (seeded) await stack.deleteUser(seeded.user.id).catch(() => undefined);
});

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const MOD = process.platform === 'darwin' ? 'Meta' : 'Control';

type Box = { x: number; y: number; w: number; h: number };

/** The board's canvas area on screen, once it has stopped moving (a smooth scroll, a panel). */
async function stageBox(): Promise<Box> {
  await page.evaluate(() =>
    document.querySelector('[data-block-kind="board"]')?.scrollIntoView({ block: 'center' }),
  );
  const read = () =>
    page.evaluate(() => {
      const r = document
        .querySelector('[data-block-kind="board"] .board-stage')!
        .getBoundingClientRect();
      return { x: r.left, y: r.top, w: r.width, h: r.height };
    });
  let last = await read();
  for (let i = 0; i < 40; i++) {
    await pause(120);
    const now = await read();
    if (Object.keys(now).every((k) => now[k as keyof Box] === last[k as keyof Box])) return now;
    last = now;
  }
  return last;
}

/**
 * Presses at `from`, moves in steps to `to`, one move a frame (the harness's pointerDrag), lets go
 * and lets the board settle. Excalidraw handles a drag's pointer moves once a frame and keeps the
 * first of each frame (its throttleRAF has no trailing call): a move that comes in the same frame
 * as the one before it is dropped, and when it is a drag's last move, the marquee ends one step
 * short (round 2, 2026-11-29: the flaky drag-select in a column). The browser hands a person's
 * moves over once a frame, so a drag here does too.
 */
async function drag(from: { x: number; y: number }, to: { x: number; y: number }, steps = 12) {
  await pointerDrag(page, from, to, steps);
  await pause(300);
}

type El = Record<string, unknown> & { id: string; type: string };

/** The board's live elements on the server. */
async function serverElements(): Promise<El[]> {
  const rows = (await stack.select('page_blocks', {
    user_id: `eq.${seeded.user.id}`,
    collection_id: `eq.${seeded.ids.trip}`,
    kind: 'eq.node',
  })) as { deleted_at: string | null; block_props: { el: El } }[];
  return rows
    .filter((r) => r.deleted_at == null && !r.block_props.el.isDeleted)
    .map((r) => r.block_props.el);
}

const selected = () =>
  page.evaluate(() =>
    Number(document.querySelector('.board-sel')?.getAttribute('data-count') ?? 0),
  );

/** Picks a tool from the dock. */
async function tool(name: string) {
  await page.click(`[data-block-kind="board"] .board-dock [data-tool="${name}"]`);
  await pause(150);
}

/** Types a text with the text tool where `at` is, and finishes it. */
async function writeText(at: { x: number; y: number }, text: string) {
  await tool('text');
  await page.mouse.click(at.x, at.y);
  await pause(250);
  await page.keyboard.type(text);
  await page.keyboard.press('Escape');
  await pause(250);
}

test('the board has one toolbar, the dock at the bottom right, and none of Excalidraw’s chrome', async () => {
  await addBoard();
  const box = await stageBox();
  const look = await page.evaluate(() => {
    const board = document.querySelector('[data-block-kind="board"]')!;
    const shown = (sel: string) =>
      [...board.querySelectorAll<HTMLElement>(sel)].filter((e) => {
        const r = e.getBoundingClientRect();
        return r.width > 0 && r.height > 0 && getComputedStyle(e).visibility !== 'hidden';
      }).length;
    const dock = board.querySelector('.board-dock')!.getBoundingClientRect();
    return {
      toolbars: shown('[role="toolbar"]'),
      dock: { right: dock.right, bottom: dock.bottom },
      tiles: [...board.querySelectorAll('.board-dock .dock-tile')].map((b) =>
        b.getAttribute('aria-label'),
      ),
      adds: [...board.querySelectorAll('button')].filter(
        (b) => b.getAttribute('aria-label') === 'Add from collection',
      ).length,
      chrome: {
        excalidrawUi: shown('.layer-ui__wrapper, .App-top-bar, .App-bottom-bar'),
        menu: shown('.main-menu-trigger, .dropdown-menu-button'),
        library: shown('.default-sidebar-trigger, .sidebar'),
        undo: shown('.undo-redo-buttons, button[aria-label="Undo"]'),
        welcome: shown('.welcome-screen-center'),
        hints: shown('.HintViewer'),
        titleBar: shown('.board-bar'),
      },
    };
  });
  expect(look.toolbars).toBe(1);
  expect(Math.abs(box.x + box.w - 12 - look.dock.right)).toBeLessThan(3);
  expect(Math.abs(box.y + box.h - 12 - look.dock.bottom)).toBeLessThan(3);
  expect(look.tiles).toEqual([
    'Select',
    'Hand',
    'Note',
    'Column',
    'Text',
    'Shape',
    'Arrow',
    'Draw',
    'Eraser',
    'Add from collection',
    expect.stringMatching(/^Zoom \d+%, zoom to fit$/),
    'Open full screen',
  ]);
  expect(look.adds).toBe(1);
  expect(look.chrome).toEqual({
    excalidrawUi: 0,
    menu: 0,
    library: 0,
    undo: 0,
    welcome: 0,
    hints: 0,
    titleBar: 0,
  });
  // A tile's tip is its name and its key.
  await page.hover('[data-block-kind="board"] .board-dock [data-tool="note"]');
  await waitFor(
    page,
    () =>
      [...document.querySelectorAll('[data-radix-popper-content-wrapper]')].some(
        (e) =>
          e.querySelector('span')?.textContent === 'Note' &&
          e.querySelector('kbd')?.textContent === 'N',
      ),
    undefined,
  );
});

const NOTE = 'Pack the sunscreen, the hats and the big blue towel for the beach day';
let note: El;
/** Where the scene's origin is on the board (the view never moves here: the user owns it). */
let origin = { x: 0, y: 0 };
/** A scene point on screen (the zoom stays 100%). */
const onScreen = (box: Box, p: { x: number; y: number }) => ({
  x: box.x + origin.x + p.x,
  y: box.y + origin.y + p.y,
});
const middle = (e: El) => ({
  x: Number(e.x) + Number(e.width) / 2,
  y: Number(e.y) + Number(e.height) / 2,
});

test('a note is placed with the Note tool, typed into at once, and wraps inside its card', async () => {
  const box = await stageBox();
  await tool('note');
  await page.mouse.click(box.x + 120, box.y + 90);
  await pause(300);
  await page.keyboard.type(NOTE);
  await page.keyboard.press('Escape');
  const els = await poll(
    serverElements,
    (list) => list.some((e) => e.type === 'text' && e.originalText === NOTE),
    20_000,
  );
  const text = els.find((e) => e.type === 'text' && e.originalText === NOTE)!;
  note = els.find((e) => e.id === text.containerId)!;
  expect(note).toBeTruthy();
  // The note's corner is where the board was pressed, and the view stayed where it was.
  origin = { x: 120 - Number(note.x), y: 90 - Number(note.y) };
  expect(await page.evaluate(() => document.querySelector('.board-zoom')?.textContent)).toBe(
    '100%',
  );
  expect((note.customData as { kind?: string }).kind).toBe('note');
  expect(note.width).toBe(240);
  expect(text.textAlign).toBe('left');
  expect(text.verticalAlign).toBe('top');
  // Wrapped to the card, which grew to hold it.
  expect(String(text.text)).toContain('\n');
  expect(note.height as number).toBeGreaterThan(64);
});

test('texts drag-selected from empty canvas take one size and one font together', async () => {
  const box = await stageBox();
  // One under another: the bar over each finished text is not where the next one goes.
  const at = (i: number) => ({ x: box.x + 520, y: box.y + 120 + i * 90 });
  for (const [i, text] of TEXTS.entries()) await writeText(at(i), text);
  await poll(
    serverElements,
    (list) => TEXTS.every((s) => list.some((e) => e.originalText === s)),
    20_000,
  );
  await tool('selection');
  // A press on empty canvas clears the selection; then a drag from empty canvas past all three.
  await page.mouse.click(box.x + 480, box.y + box.h - 120);
  await pause(200);
  expect(await selected()).toBe(0);
  await drag({ x: box.x + 470, y: box.y + 70 }, { x: box.x + 820, y: box.y + 380 });
  await waitFor(
    page,
    () => document.querySelector('.board-sel[data-count="3"]') !== null,
    undefined,
  );
  await page.click('.board-sel [data-size="l"]');
  // The font, from the bar's menu.
  await page.click('.board-sel [data-sel="font"]');
  await waitFor(page, () => document.querySelector('[data-font="hand"]') !== null, undefined);
  await page.click('[data-font="hand"]');
  const els = await poll(
    serverElements,
    (list) =>
      TEXTS.every((s) => {
        const e = list.find((x) => x.originalText === s);
        return e?.fontSize === 28 && e.fontFamily === 5;
      }),
    20_000,
  );
  for (const s of TEXTS) {
    const e = els.find((x) => x.originalText === s)!;
    expect([e.fontSize, e.fontFamily]).toEqual([28, 5]);
  }
});

test('a click selects one text, and a shift-click adds another', async () => {
  const box = await stageBox();
  // Off everything first.
  await page.mouse.click(box.x + 480, box.y + box.h - 120);
  await pause(200);
  expect(await selected()).toBe(0);
  const els = await serverElements();
  const at = (s: string) => onScreen(box, middle(els.find((x) => x.originalText === s)!));
  const a = at('Tickets');
  const b = at('Hotel');
  await page.mouse.click(a.x, a.y);
  await pause(200);
  expect(await selected()).toBe(1);
  await page.keyboard.down('Shift');
  await page.mouse.click(b.x, b.y);
  await page.keyboard.up('Shift');
  await pause(200);
  expect(await selected()).toBe(2);
  // The keys stay with the board (⌘G, Delete): the page does not take the shift-click as a
  // selection of its blocks.
  expect(
    await page.evaluate(
      () => document.activeElement?.closest('[data-block-kind="board"]') !== null,
    ),
  ).toBe(true);
});

test('a double-click types into a text in place, and the bar changes its size while it stays open', async () => {
  const box = await stageBox();
  await writeText({ x: box.x + 700, y: box.y + 40 }, 'Museum');
  let els = await poll(serverElements, (list) => list.some((e) => e.originalText === 'Museum'));
  const museum = els.find((e) => e.originalText === 'Museum')!;
  await tool('selection');
  await page.mouse.click(box.x + 480, box.y + box.h - 120);
  await pause(200);
  // One click selects it: the bar is there, nothing is being typed.
  const at = onScreen(box, middle(museum));
  await page.mouse.click(at.x, at.y);
  await waitFor(
    page,
    () => document.querySelector('.board-sel[data-count="1"]') !== null,
    undefined,
  );
  expect(await page.$('.excalidraw-wysiwyg')).toBeNull();
  // A double-click types into it, where it is.
  await page.mouse.click(at.x, at.y, { count: 2 });
  await waitFor(
    page,
    () => document.activeElement?.classList.contains('excalidraw-wysiwyg') ?? false,
    undefined,
  );
  // Excalidraw selects the whole text to type over; the caret goes to its end instead.
  await page.keyboard.press('ArrowRight');
  // The bar's size, pressed while typing: the text stays open and takes it.
  await page.click('.board-sel [data-size="xl"]');
  await pause(200);
  expect(await page.$('.excalidraw-wysiwyg')).not.toBeNull();
  await page.keyboard.type(' day');
  await page.keyboard.press('Escape');
  els = await poll(serverElements, (list) =>
    list.some((e) => e.id === museum.id && e.originalText === 'Museum day' && e.fontSize === 36),
  );
  expect(els.find((e) => e.id === museum.id)).toMatchObject({
    originalText: 'Museum day',
    fontSize: 36,
  });
});

test('Group puts the selection in a glass cell that moves as one, and ⇧⌘G takes it away', async () => {
  const box = await stageBox();
  await page.mouse.click(box.x + 480, box.y + box.h - 120);
  await pause(200);
  await drag({ x: box.x + 470, y: box.y + 70 }, { x: box.x + 840, y: box.y + 400 });
  await waitFor(
    page,
    () => document.querySelector('.board-sel[data-count="3"]') !== null,
    undefined,
  );
  await page.click('.board-sel [data-sel="group"]');
  let els = await poll(
    serverElements,
    (list) => list.some((e) => (e.customData as { kind?: string } | null)?.kind === 'cell'),
    20_000,
  );
  const cell = els.find((e) => (e.customData as { kind?: string } | null)?.kind === 'cell')!;
  const group = (cell.groupIds as string[])[0];
  const texts = TEXTS.map((s) => els.find((e) => e.originalText === s)!);
  for (const e of texts) expect(e.groupIds).toContain(group);
  // Dragging one text moves them all, and the cell.
  const before = new Map([cell, ...texts].map((e) => [e.id, Number(e.x)]));
  const t0 = texts[0];
  const from = onScreen(box, middle(t0));
  await drag(from, { x: from.x, y: from.y + 120 });
  const moved = (list: El[], e: El) => Number(list.find((x) => x.id === e.id)?.y) - Number(e.y);
  els = await poll(serverElements, (list) => moved(list, t0) > 60, 20_000);
  // As far as the pointer went (Excalidraw keeps its first few pixels as the drag's threshold).
  const dy = moved(els, t0);
  expect(dy).toBeGreaterThan(100);
  expect(dy).toBeLessThanOrEqual(120);
  for (const was of [cell, ...texts]) {
    const now = els.find((e) => e.id === was.id)!;
    expect(Number(now.y) - Number(was.y)).toBeCloseTo(dy, 0);
    expect(Number(now.x)).toBeCloseTo(before.get(was.id)!, 0);
  }
  // Ungroup from the keyboard: the cell goes, the texts stay, out of the group.
  await page.keyboard.down(MOD);
  await page.keyboard.down('Shift');
  await page.keyboard.press('KeyG');
  await page.keyboard.up('Shift');
  await page.keyboard.up(MOD);
  els = await poll(serverElements, (list) => !list.some((e) => e.id === cell.id), 20_000);
  for (const s of TEXTS) {
    const e = els.find((x) => x.originalText === s)!;
    expect(e.groupIds).not.toContain(group);
  }
});

test('a column takes a note dropped into it and stacks it at its top', async () => {
  const box = await stageBox();
  await page.mouse.click(box.x + 480, box.y + box.h - 120);
  await tool('column');
  await page.mouse.click(box.x + 120, box.y + 230);
  await pause(300);
  // Its name is being typed.
  await page.keyboard.down(MOD);
  await page.keyboard.press('KeyA');
  await page.keyboard.up(MOD);
  await page.keyboard.type('Beach');
  await page.keyboard.press('Enter');
  await pause(300);
  let els = await poll(
    serverElements,
    (list) => list.some((e) => e.type === 'frame' && e.name === 'Beach'),
    20_000,
  );
  const column = els.find((e) => e.type === 'frame' && e.name === 'Beach')!;
  expect((column.customData as { kind?: string }).kind).toBe('column');
  // The note, dragged by its middle to the column's middle.
  const n = els.find((e) => e.id === note.id)!;
  await page.mouse.click(box.x + 480, box.y + box.h - 120);
  await tool('selection');
  // Held 30 px into the note, dropped with the note across the column's middle, near its top.
  const grip = onScreen(box, { x: Number(n.x) + 30, y: Number(n.y) + 20 });
  const into = onScreen(box, {
    x: Number(column.x) + Number(column.width) / 2 - Number(n.width) / 2 + 30,
    y: Number(column.y) + 40,
  });
  await drag(grip, into, 16);
  els = await poll(
    serverElements,
    (list) => {
      const m = list.find((e) => e.id === note.id);
      const c = list.find((e) => e.id === column.id);
      return Boolean(
        m && c && m.frameId === c.id && Math.abs(Number(m.y) - (Number(c.y) + 22)) < 1,
      );
    },
    20_000,
  );
  const m = els.find((e) => e.id === note.id)!;
  const c = els.find((e) => e.id === column.id)!;
  expect(m.frameId).toBe(c.id);
  // The column's padding (16) and the note's paper past its box (6).
  expect(Number(m.x)).toBeCloseTo(Number(c.x) + 22, 0);
  expect(Number(m.y)).toBeCloseTo(Number(c.y) + 22, 0);
  // The column holds the note.
  expect(Number(c.height)).toBeGreaterThanOrEqual(Number(m.height) + 44);
  // A note placed with the Note tool in the column's free space joins it, under the first.
  await tool('note');
  const spot = onScreen(box, {
    x: Number(c.x) + 40,
    y: Number(m.y) + Number(m.height) + 20,
  });
  await page.mouse.click(spot.x, spot.y);
  await pause(300);
  await page.keyboard.type('Snacks');
  await page.keyboard.press('Escape');
  els = await poll(
    serverElements,
    (list) => {
      const t = list.find((e) => e.originalText === 'Snacks');
      const card = t && list.find((e) => e.id === t.containerId);
      return Boolean(card && card.frameId === column.id && Number(card.x) === Number(m.x));
    },
    20_000,
  );
  const snack = els.find(
    (e) => e.id === els.find((x) => x.originalText === 'Snacks')!.containerId,
  )!;
  const first = els.find((e) => e.id === note.id)!;
  // Stacked: the column's gap (14) and both papers' edges (6 each) between them.
  expect(Number(snack.y)).toBeCloseTo(Number(first.y) + Number(first.height) + 6 + 14 + 6, 0);

  // Both grouped in the column: the glass cell stays with them, the group stacked as one card.
  // (Drag-selected from beside the column: a shift-click on a board is the page's block
  // selection's for now, see the shift-click test.)
  await tool('selection');
  await page.mouse.click(box.x + 480, box.y + box.h - 120);
  const col = els.find((e) => e.id === column.id)!;
  await drag(
    onScreen(box, { x: Number(col.x) - 16, y: Number(first.y) - 10 }),
    onScreen(box, {
      x: Number(col.x) + Number(col.width) - 6,
      y: Number(snack.y) + Number(snack.height) + 10,
    }),
  );
  await waitFor(
    page,
    () => document.querySelector('.board-sel[data-count="2"]') !== null,
    undefined,
  );
  await page.keyboard.down(MOD);
  await page.keyboard.press('KeyG');
  await page.keyboard.up(MOD);
  const inCell = (list: El[]) => {
    const cell = list.find(
      (e) => (e.customData as { kind?: string } | null)?.kind === 'cell' && e.frameId === column.id,
    );
    if (!cell) return false;
    const pad = 16;
    return [first, snack].every((n) => {
      const m = list.find((e) => e.id === n.id)!;
      return (
        Number(m.x) >= Number(cell.x) &&
        Number(m.y) >= Number(cell.y) &&
        Number(m.y) + Number(m.height) <= Number(cell.y) + Number(cell.height) &&
        Math.abs(Number(cell.y) - (Number(list.find((e) => e.id === column.id)!.y) + pad)) < 1
      );
    });
  };
  els = await poll(serverElements, inCell, 20_000);
  expect(inCell(els)).toBe(true);
});

test('a key of a part the board hides opens nothing that keeps the focus: ⌘F, then N', async () => {
  const box = await stageBox();
  await tool('selection');
  await page.mouse.click(box.x + 480, box.y + box.h - 120);
  await page.keyboard.down(MOD);
  await page.keyboard.press('KeyF');
  await page.keyboard.up(MOD);
  await pause(300);
  const after = await page.evaluate(() => ({
    sidebar: [...document.querySelectorAll<HTMLElement>('[data-block-kind="board"] .sidebar')]
      .length,
    typing: document.activeElement?.matches('input, textarea') ?? false,
  }));
  expect(after).toEqual({ sidebar: 0, typing: false });
  // The keys still reach the board: N takes the note tool.
  await page.keyboard.press('KeyN');
  await waitFor(
    page,
    () =>
      document
        .querySelector('[data-block-kind="board"] .board-dock [data-tool="note"]')
        ?.getAttribute('aria-pressed') === 'true',
    undefined,
  );
  await page.keyboard.press('KeyV');
});

test('text pasted onto the board is one note, its lines kept, not a text per line', async () => {
  const box = await stageBox();
  await tool('selection');
  await page.mouse.click(box.x + 480, box.y + box.h - 120);
  await pause(200);
  const LIST = 'Beach list\n- towels\n- sunscreen\n- the big umbrella';
  await page.evaluate(async (t) => {
    await navigator.clipboard.write([
      new ClipboardItem({ 'text/plain': new Blob([t], { type: 'text/plain' }) }),
    ]);
  }, LIST);
  const before = (await serverElements()).filter((e) => e.type === 'text').length;
  await page.keyboard.down(MOD);
  await page.keyboard.press('KeyV');
  await page.keyboard.up(MOD);
  const els = await poll(serverElements, (list) => list.some((e) => e.originalText === LIST));
  const text = els.find((e) => e.originalText === LIST)!;
  const card = els.find((e) => e.id === text.containerId)!;
  expect((card.customData as { kind?: string }).kind).toBe('note');
  // One text more, not four.
  expect(els.filter((e) => e.type === 'text')).toHaveLength(before + 1);
});

test('the board’s height is dragged from the handle under it and kept', async () => {
  const box = await stageBox();
  // Out of the way of the pointer elsewhere, so it is not only found by hovering: it shows at
  // rest, under the board's edge, not over its canvas.
  await page.mouse.move(10, 10);
  await pause(300);
  const handle = await page.evaluate(() => {
    const el = document.querySelector('[data-block-kind="board"] .board-resize')!;
    const r = el.getBoundingClientRect();
    const grip = el.querySelector('.board-resize-grip')!;
    return {
      x: r.left + r.width / 2,
      y: r.top + r.height / 2,
      top: r.top,
      shown: Number(getComputedStyle(grip).opacity),
    };
  });
  expect(handle.shown).toBe(1);
  expect(handle.top).toBeGreaterThanOrEqual(box.y + box.h - 1);
  await drag(handle, { x: handle.x, y: handle.y + 160 }, 10);
  const rows = await poll(
    async () =>
      (await stack.select('page_blocks', {
        user_id: `eq.${seeded.user.id}`,
        collection_id: `eq.${seeded.ids.trip}`,
        kind: 'eq.board',
      })) as { block_props: { height?: number } }[],
    (list) => list[0]?.block_props.height === 640,
    20_000,
  );
  expect(rows[0].block_props.height).toBe(640);
});

/** Scene points on screen as the board paints its grounds now: (scene + scroll) × zoom. */
async function sceneOnScreen(points: { x: number; y: number }[]) {
  return page.evaluate((list) => {
    const board = document.querySelector('[data-block-kind="board"]')!;
    const m = /scale\(([-\d.e]+)\)\s*translate\(([-\d.e]+)px,\s*([-\d.e]+)px\)/.exec(
      board.querySelector<HTMLElement>('.board-under')!.style.transform,
    )!;
    const [zoom, sx, sy] = [Number(m[1]), Number(m[2]), Number(m[3])];
    const canvas = board.querySelector('.board-canvas')!.getBoundingClientRect();
    return list.map((p) => ({
      x: canvas.left + (p.x + sx) * zoom,
      y: canvas.top + (p.y + sy) * zoom,
    }));
  }, points);
}

test('the selection’s bar never covers the board’s title', async () => {
  // Round 2 (2026-11-29, the journeys' shot 05g-two-selected-1440): on a named board, notes
  // selected near its top left got their bar right over the board's glass title.
  await stageBox();
  // A board is named where its title shows: in full screen.
  await tool('full');
  await waitFor(
    page,
    () => document.querySelector('[data-block-kind="board"] .board-shell:modal') !== null,
    undefined,
  );
  await page.click('[data-block-kind="board"] [aria-label="Whiteboard title"]');
  await page.keyboard.type('Lisbon days');
  await page.keyboard.press('Enter');
  await tool('full');
  await waitFor(
    page,
    () => document.querySelector('[data-block-kind="board"] .board-shell:modal') === null,
    undefined,
  );
  await pause(600);
  const box = await stageBox();
  // A note at the top left, just under where the title stands.
  await tool('note');
  await page.mouse.click(box.x + 40, box.y + 64);
  await pause(300);
  await page.keyboard.type('Pastéis de nata');
  await page.keyboard.press('Escape');
  await poll(serverElements, (list) => list.some((e) => e.originalText === 'Pastéis de nata'));
  // Selected with a click, the pointer still on the board: the named board shows its title.
  await tool('selection');
  await page.mouse.click(box.x + 480, box.y + box.h - 120);
  await pause(200);
  await page.mouse.click(box.x + 160, box.y + 94);
  await waitFor(
    page,
    () => document.querySelector('.board-sel[data-count="1"]') !== null,
    undefined,
  );
  await waitFor(
    page,
    () => {
      const title = document.querySelector('[data-block-kind="board"] .board-title');
      return title !== null && getComputedStyle(title).opacity === '1';
    },
    undefined,
  );
  const look = await page.evaluate(() => {
    const r = (sel: string) => {
      const b = document.querySelector(sel)!.getBoundingClientRect();
      return { left: b.left, top: b.top, right: b.right, bottom: b.bottom };
    };
    return {
      title: r('[data-block-kind="board"] .board-title'),
      bar: r('.board-sel'),
      named: document.querySelector('[data-block-kind="board"] .board-title[data-titled]') !== null,
    };
  });
  expect(look.named).toBe(true);
  const { title, bar } = look;
  const meets =
    bar.left < title.right &&
    title.left < bar.right &&
    bar.top < title.bottom &&
    title.top < bar.bottom;
  expect({ title, bar, meets }).toMatchObject({ meets: false });
});

test('a press after what is above the board grew, with no scroll, lands on what is under it', async () => {
  // Round 2 (2026-11-29): the board moves when what is above it grows or shrinks, and nothing
  // scrolls. Excalidraw kept the canvas's old offset, so a press landed off by the distance the
  // board moved (offsets.ts). Here the page's title gets longer and wraps.
  await stageBox();
  // The page at its top, by the wheel beside the board: a pane at its top keeps no scroll anchor,
  // so nothing scrolls when the title grows.
  const gutter = await page.evaluate(() => {
    const pane = document.querySelector<HTMLElement>('.main-scroll')!.getBoundingClientRect();
    const at = { x: pane.left + 8, y: innerHeight / 2 };
    const under = document.elementFromPoint(at.x, at.y);
    return { ...at, onBoard: under?.closest('[data-block-kind="board"]') != null };
  });
  expect(gutter.onBoard).toBe(false);
  await page.mouse.move(gutter.x, gutter.y);
  await page.mouse.wheel({ deltaY: -6000 });
  await pause(600);
  const scrolled = () =>
    page.evaluate(() => document.querySelector<HTMLElement>('.main-scroll')!.scrollTop);
  expect(await scrolled()).toBe(0);
  const stageTop = () =>
    page.evaluate(
      () =>
        document.querySelector('[data-block-kind="board"] .board-stage')!.getBoundingClientRect()
          .top,
    );
  await page.click('[aria-label="Collection name"]');
  // The pointer comes to rest on the board before the title grows.
  const was = await page.evaluate(() => {
    const r = document
      .querySelector('[data-block-kind="board"] .board-stage')!
      .getBoundingClientRect();
    return { top: r.top, x: r.left + 30, y: Math.min(r.bottom, innerHeight) - 30 };
  });
  await page.mouse.move(was.x, was.y);
  await pause(200);
  await page.keyboard.press('End');
  await page.keyboard.type(' with the tram up to the castle, pastéis in Belém, a day by the sea');
  await page.keyboard.press('Enter');
  await pause(800);
  expect(await scrolled()).toBe(0);
  expect((await stageTop()) - was.top).toBeGreaterThan(30);
  // A press on a text, where the board paints it now (one nothing else lies over: the pasted
  // note went to the middle of the view).
  const els = await serverElements();
  const middleOf = (e: El) => ({
    x: Number(e.x) + Number(e.width) / 2,
    y: Number(e.y) + Number(e.height) / 2,
  });
  const clear = (e: El) =>
    !els.some((o) => {
      if (o.id === e.id || o.type === 'frame') return false;
      const p = middleOf(e);
      const [x, y, w, h] = [o.x, o.y, o.width, o.height].map(Number);
      return p.x >= x - 10 && p.x <= x + w + 10 && p.y >= y - 10 && p.y <= y + h + 10;
    });
  const texts = els.filter(
    (e) =>
      e.type === 'text' && !e.containerId && TEXTS.includes(String(e.originalText)) && clear(e),
  );
  const points = await sceneOnScreen(texts.map(middleOf));
  const fits = await page.evaluate(() => {
    const stage = document
      .querySelector('[data-block-kind="board"] .board-stage')!
      .getBoundingClientRect();
    const dock = document
      .querySelector('[data-block-kind="board"] .board-dock')!
      .getBoundingClientRect();
    return {
      top: stage.top + 60,
      bottom: Math.min(stage.bottom, innerHeight, dock.top) - 20,
      left: stage.left + 20,
      right: stage.right - 20,
    };
  });
  // The pointer rested on the board while it moved, so it never came onto it: hovering lands true
  // as well (review of round 2). Over a text Excalidraw shows its move cursor; with the old offset
  // it would look as far below the pointer as the board moved, so the text taken is one with bare
  // canvas there, and the cursor over it shows whether the hover found it.
  const shift = (await stageTop()) - was.top;
  const zoom = await page.evaluate(() =>
    Number(
      /scale\(([-\d.e]+)\)/.exec(
        document.querySelector<HTMLElement>('[data-block-kind="board"] .board-under')!.style
          .transform,
      )![1],
    ),
  );
  /** A scene point with nothing within 12 px (a column's name above it counts). */
  const bare = (p: { x: number; y: number }) =>
    els.every((o) => {
      const [x, y, w, h] = [o.x, o.y, o.width, o.height].map(Number);
      const m = 12 / zoom;
      const top = o.type === 'frame' ? y - 32 / zoom : y;
      return p.x < x - m || p.x > x + w + m || p.y < top - m || p.y > y + h + m;
    });
  const inside = (p: { x: number; y: number }) =>
    p.y > fits.top && p.y < fits.bottom && p.x > fits.left && p.x < fits.right;
  const i = points.findIndex(
    (p, j) =>
      inside(p) && bare({ x: middleOf(texts[j]).x, y: middleOf(texts[j]).y + shift / zoom }),
  );
  expect(i, JSON.stringify({ shift, zoom, points, fits })).toBeGreaterThanOrEqual(0);
  const target = points[i];
  await moveTo(page, target.x, target.y);
  expect(
    await page.evaluate(
      () =>
        document.querySelector<HTMLElement>('[data-block-kind="board"] canvas.interactive')!.style
          .cursor,
    ),
  ).toBe('move');
  await page.mouse.click(target.x, target.y);
  await waitFor(
    page,
    () => document.querySelector('.board-sel[data-count="1"]') !== null,
    undefined,
    5_000,
  );
  // The one under the pointer: a double-click types into it.
  await page.mouse.click(target.x, target.y, { count: 2 });
  await waitFor(
    page,
    () => document.activeElement?.classList.contains('excalidraw-wysiwyg') ?? false,
    undefined,
  );
  expect(await page.evaluate(() => (document.activeElement as HTMLTextAreaElement).value)).toBe(
    texts[i].originalText,
  );
  await page.keyboard.press('Escape');
});

test('a click after the page scrolls lands on what is under it (a board mounted on a short page)', async () => {
  // Integration check, 2026-11-29, on the user's Organization board: Excalidraw hears scrolls
  // only from the container that could scroll when it mounted, else the document. A board that
  // mounts while its page fits the window gets the document; once the page grows and scrolls in
  // its main pane, every click landed off by the distance scrolled (offsets.ts).
  const tall = await page.evaluate(
    () => document.querySelector<HTMLElement>('.main-scroll')!.scrollHeight,
  );
  await page.setViewport({ width: 1440, height: tall + 400 });
  await page.reload();
  await waitFor(
    page,
    () => document.querySelector('[data-block-kind="board"] .board-shell[data-loaded]') !== null,
    undefined,
    30_000,
  );
  await pause(1500);
  expect(
    await page.evaluate(() => {
      const el = document.querySelector<HTMLElement>('.main-scroll')!;
      return el.scrollHeight <= el.clientHeight;
    }),
  ).toBe(true);
  // The window gets its usual height back, and the page scrolls by its wheel, off the board.
  await page.setViewport({ width: 1440, height: 1000 });
  await pause(500);
  const head = await page.evaluate(() => {
    const r = document.querySelector('[data-page] h1, [data-page] header')!.getBoundingClientRect();
    return { x: r.left + 20, y: r.top + r.height / 2 };
  });
  await page.mouse.move(head.x, head.y);
  await page.mouse.wheel({ deltaY: 180 });
  await pause(600);
  expect(
    await page.evaluate(() => document.querySelector<HTMLElement>('.main-scroll')!.scrollTop),
  ).toBeGreaterThan(60);
  // Scene to screen as the board paints its grounds: (scene + scroll) × zoom.
  const els = await serverElements();
  const target = await page.evaluate(
    (list) => {
      const board = document.querySelector('[data-block-kind="board"]')!;
      const m = /scale\(([-\d.e]+)\)\s*translate\(([-\d.e]+)px,\s*([-\d.e]+)px\)/.exec(
        board.querySelector<HTMLElement>('.board-under')!.style.transform,
      )!;
      const [zoom, sx, sy] = [Number(m[1]), Number(m[2]), Number(m[3])];
      const canvas = board.querySelector('.board-canvas')!.getBoundingClientRect();
      const stage = board.querySelector('.board-stage')!.getBoundingClientRect();
      const dock = board.querySelector('.board-dock')!.getBoundingClientRect();
      for (const e of list) {
        const x = canvas.left + (e.x + e.width / 2 + sx) * zoom;
        const y = canvas.top + (e.y + e.height / 2 + sy) * zoom;
        const inside = x > stage.left + 20 && x < stage.right - 20 && y > stage.top + 60;
        if (inside && y < Math.min(stage.bottom, innerHeight) - 20 && y < dock.top - 10)
          return { x, y, stage: { x: stage.left, y: stage.top, h: stage.height } };
      }
      return null;
    },
    els
      .filter((e) => e.type === 'text' && !e.containerId && TEXTS.includes(String(e.originalText)))
      .map((e) => ({
        x: Number(e.x),
        y: Number(e.y),
        width: Number(e.width),
        height: Number(e.height),
      })),
  );
  expect(target).not.toBeNull();
  await page.mouse.click(target!.stage.x + 24, target!.stage.y + target!.stage.h - 24);
  await pause(200);
  expect(await selected()).toBe(0);
  await page.mouse.click(target!.x, target!.y);
  await waitFor(
    page,
    () => document.querySelector('.board-sel[data-count="1"]') !== null,
    undefined,
    5_000,
  );
});

/** A point on the board, on screen, with nothing on it (clear of the title, the dock, the bar). */
async function emptySpot(): Promise<{ x: number; y: number }> {
  const els = await serverElements();
  const boxes = await sceneOnScreen(
    els.flatMap((e) => [
      { x: Number(e.x), y: Number(e.y) },
      { x: Number(e.x) + Number(e.width), y: Number(e.y) + Number(e.height) },
    ]),
  );
  const stage = await page.evaluate(() => {
    const r = document
      .querySelector('[data-block-kind="board"] .board-stage')!
      .getBoundingClientRect();
    const dock = document.querySelector('[data-block-kind="board"] .board-dock')!;
    return {
      left: r.left,
      top: r.top,
      right: r.right,
      bottom: Math.min(r.bottom, innerHeight, dock.getBoundingClientRect().top),
    };
  });
  // A note is 240 wide and about 70 high from where it is placed.
  for (let y = stage.top + 70; y < stage.bottom - 110; y += 20) {
    for (let x = stage.right - 300; x > stage.left + 20; x -= 20) {
      const clear = els.every((_, i) => {
        const a = boxes[i * 2];
        const b = boxes[i * 2 + 1];
        return x + 260 < a.x || x - 20 > b.x || y + 90 < a.y || y - 20 > b.y;
      });
      if (clear) return { x, y };
    }
  }
  throw new Error('no empty spot on the board');
}

const reloadBoard = async () => {
  await page.reload();
  await waitFor(
    page,
    () => document.querySelector('[data-block-kind="board"] .board-shell[data-loaded]') !== null,
    undefined,
    30_000,
  );
};

test('what was typed or moved on the board just before a reload is kept', async () => {
  // Round 2 (2026-11-29, the search-capture agent's probe in Firefox): the board writes its scene
  // 300 ms after a change, and Firefox drops an IndexedDB write started as the page goes. A
  // reload (or a closed tab) inside that window lost what was typed or moved last.
  await stageBox();
  const at = await emptySpot();
  await tool('note');
  await page.mouse.click(at.x, at.y);
  await pause(300);
  // All but the last key is written (300 ms after it is typed); the last key, and the reload.
  await page.keyboard.type('Ferry to Cacilhas at dus');
  await poll(serverElements, (list) =>
    list.some((e) => e.originalText === 'Ferry to Cacilhas at dus'),
  );
  await page.keyboard.press('k');
  await reloadBoard();
  const FERRY = 'Ferry to Cacilhas at dusk';
  let els = await poll(
    serverElements,
    (list) => list.some((e) => e.originalText === FERRY),
    30_000,
  );
  const text = els.find((e) => e.originalText === FERRY);
  expect(text?.originalText).toBe(FERRY);
  const card = els.find((e) => e.id === text!.containerId)!;
  // Moved with the keys (⇧↓ moves 5 px), and the page reloads at once.
  await stageBox();
  await tool('selection');
  const [mid] = await sceneOnScreen([
    { x: Number(card.x) + 30, y: Number(card.y) + Number(card.height) / 2 },
  ]);
  await page.mouse.click(mid.x, mid.y);
  await waitFor(
    page,
    () => document.querySelector('.board-sel[data-count="1"]') !== null,
    undefined,
  );
  await page.keyboard.down('Shift');
  for (let i = 0; i < 6; i++) await page.keyboard.press('ArrowDown');
  await page.keyboard.up('Shift');
  await reloadBoard();
  els = await poll(
    serverElements,
    (list) => Number(list.find((e) => e.id === card.id)?.y) === Number(card.y) + 30,
    30_000,
  );
  expect(Number(els.find((e) => e.id === card.id)?.y)).toBe(Number(card.y) + 30);
  // Its text went with it.
  expect(Number(els.find((e) => e.id === text!.id)?.y)).toBe(Number(text!.y) + 30);
});

test('a rescued edit never overwrites a newer one made on another device meanwhile', async () => {
  // Round 2: what the board kept as the page went comes back on the next load only where nothing
  // newer was stored since. Here the tab goes with a move unsaved, the Mac moves the same note
  // later, and the board opens again: the Mac's move stays.
  const els = await serverElements();
  const text = els.find((e) => e.originalText === 'Ferry to Cacilhas at dusk')!;
  const card = els.find((e) => e.id === text.containerId)!;
  await stageBox();
  await tool('selection');
  const [mid] = await sceneOnScreen([
    { x: Number(card.x) + 30, y: Number(card.y) + Number(card.height) / 2 },
  ]);
  await page.mouse.click(mid.x, mid.y);
  await waitFor(
    page,
    () => document.querySelector('.board-sel[data-count="1"]') !== null,
    undefined,
  );
  await page.keyboard.down('Shift');
  for (let i = 0; i < 4; i++) await page.keyboard.press('ArrowRight');
  await page.keyboard.up('Shift');
  // The tab goes at once, and the library opens again on Home: no board, so nothing takes the
  // move back yet. The move was kept in this browser as the tab went, not stored.
  const board = page.url();
  await page.goto('about:blank');
  await page.goto(board.replace(/#.*$/, '#/'));
  await waitFor(page, () => document.querySelector('nav[aria-label]') !== null, undefined, 30_000);
  const kept = await page.evaluate(() =>
    Object.entries(localStorage)
      .filter(([k]) => k.includes(':board:'))
      .map(([, v]) => v),
  );
  expect(kept).toHaveLength(1);
  const rescued = JSON.parse(JSON.parse(kept[0]).text) as { edits: { el: El }[] };
  const mine = rescued.edits.find((e) => e.el.id === card.id)!.el;
  expect(Number(mine.x)).toBe(Number(card.x) + 20);
  // The Mac moves the same note afterwards, from what the server has.
  const mac = seeded.account;
  await mac.sync();
  const rows = (await stack.select('page_blocks', {
    user_id: `eq.${seeded.user.id}`,
    collection_id: `eq.${seeded.ids.trip}`,
    kind: 'eq.node',
  })) as { id: string; deleted_at: string | null; block_props: { el: El } }[];
  const row = rows.find((r) => r.deleted_at == null && r.block_props.el.id === card.id)!;
  const stored = row.block_props.el;
  expect(Number(stored.x)).toBe(Number(card.x));
  const theirs = {
    ...stored,
    y: Number(stored.y) + 200,
    version: Number(stored.version) + 1,
    versionNonce: 7,
    updated: Date.now(),
  };
  await mac.write('page_blocks', row.id, { block_props: { el: theirs } });
  await mac.sync();
  // The board opens again (the link in the page, not a reload).
  await page.evaluate((hash) => (location.hash = hash), new URL(board).hash);
  await waitFor(
    page,
    () => document.querySelector('[data-block-kind="board"] .board-shell[data-loaded]') !== null,
    undefined,
    30_000,
  );
  // Taken back (out of localStorage into the drafts table), weighed after a sync, and set aside:
  // the drafts table no longer holds it.
  await waitFor(
    page,
    () => !Object.keys(localStorage).some((k) => k.includes(':board:')),
    undefined,
  );
  await poll(
    () =>
      page.evaluate(async () => {
        const names = (await indexedDB.databases())
          .map((d) => d.name ?? '')
          .filter((n) => n.startsWith('saver-web-prefs-'));
        for (const name of names) {
          const db = await new Promise<IDBDatabase>((resolve, reject) => {
            const r = indexedDB.open(name);
            r.onsuccess = () => resolve(r.result);
            r.onerror = () => reject(r.error);
          });
          const keys = await new Promise<string[]>((resolve) => {
            const r = db.transaction('drafts').objectStore('drafts').getAllKeys();
            r.onsuccess = () => resolve(r.result.map(String));
          });
          db.close();
          if (keys.some((k) => k.startsWith('board:'))) return true;
        }
        return false;
      }),
    (held) => !held,
    30_000,
  );
  // A write of the rescue would reach the server within a push (800 ms) and a sync.
  await pause(3000);
  const now = (await serverElements()).find((e) => e.id === card.id)!;
  expect([Number(now.x), Number(now.y)]).toEqual([Number(stored.x), Number(stored.y) + 200]);
});

const TEXTS = ['Tickets', 'Hotel', 'Trams'];
