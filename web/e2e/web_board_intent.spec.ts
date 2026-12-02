// e2e:web_board_intent (b1-board, round 3, 2026-12-01, H2): a whiteboard at rest shows its drawing
// only, and its tools come when the user reaches for it. The user, of the board's toolbar on
// 2026-11-29: "right in my face"; of quick buttons on 2026-12-01: "Not on by default". On the
// journeys' Workshop page (a board of 30 texts in groups, the shape of the user's own), with real
// input in Firefox: pointer moves in steps, real presses, Tab, the keys, a real ⌘V and real taps.
//
// - At rest, with the pointer away: no control shows on the board (the dock, the height pill and
//   the title are faded out); at 1440 px, and at 390 px on a touch screen, where only "Tap to edit
//   the board" shows.
// - A stepped pointer onto the board shows the dock, and it goes when the pointer leaves; Tab into
//   the board shows it too.
// - It stays while drawing, and while a tool or a selection is on; a press elsewhere on the page
//   puts the board down (the selection lets go, the dock goes).
// - The height pill shows on hover of the board's bottom edge, anywhere along it; Tab reaches the
//   handle and the arrows change the height.
// - A picture pasted on the board is refused in the app's own toast, not Excalidraw's.
// - On a touch screen the dock shows only after "Tap to edit the board".
import { TestStack } from '@saver/extension/sync/testing/stack';
import type { Page } from 'puppeteer-core';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  aimAt,
  CLIPBOARD_PREFS,
  MOD,
  moveTo,
  nextFrame,
  poll,
  press,
  realPaste,
  signIn,
  startWeb,
  waitFor,
  type WebHarness,
} from './harness';
import { seedJourneys, type JourneyLibrary } from './seed_journeys';

const stack = new TestStack();
let lib: JourneyLibrary;
let web: WebHarness | undefined;
let page: Page;

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

beforeAll(async () => {
  lib = await seedJourneys(stack, 'web-board-intent');
}, 300_000);

afterAll(async () => {
  await web?.close();
  if (lib) await stack.deleteUser(lib.user.id).catch(() => undefined);
});

/** Opens the Workshop page on the tab that shows its board, and waits for the board. */
async function openBoard(on: Page) {
  await waitFor(on, () => document.querySelector('[role="tablist"]') !== null, undefined, 30_000);
  await press(on, { selector: '[role="tablist"] [role="tab"]', text: 'Overview' });
  await waitFor(
    on,
    (id) => document.querySelector(`[data-block="${id}"] .board-shell[data-loaded]`) !== null,
    lib.board,
    30_000,
  );
  await aimAt(on, { selector: `[data-block="${lib.board}"] .board-stage` });
}

interface Look {
  /** Each part's opacity, with its ancestors'. */
  dock: number;
  grip: number;
  title: number;
  /** The controls a person can see on the board (the rest-state guard's rule: 8% or more). */
  controls: string[];
  stage: { x: number; y: number; w: number; h: number };
}

/** What the board shows now. */
const look = (on: Page = page): Promise<Look> =>
  on.evaluate((id) => {
    const board = document.querySelector(`[data-block="${id}"]`)!;
    const shown = (el: Element | null) => {
      if (!el) return -1;
      let o = 1;
      for (let e: Element | null = el; e; e = e.parentElement)
        o *= Number(getComputedStyle(e).opacity);
      return Math.round(o * 100) / 100;
    };
    const controls = [
      ...board.querySelectorAll<HTMLElement>(
        'button, input, textarea, [role="separator"], [role="toolbar"], [contenteditable="true"]',
      ),
    ]
      .filter((el) => {
        const r = el.getBoundingClientRect();
        if (r.width < 2 || r.height < 2 || r.bottom <= 0 || r.top >= innerHeight) return false;
        for (let e: Element | null = el; e; e = e.parentElement) {
          const s = getComputedStyle(e);
          if (s.visibility === 'hidden' || s.display === 'none') return false;
        }
        // The height handle is a bare strip along the edge: what shows of it is its pill.
        const painted =
          el.getAttribute('role') === 'separator' ? el.querySelector('.board-resize-grip') : el;
        return shown(painted) >= 0.08;
      })
      .map((el) => el.getAttribute('aria-label') || el.textContent?.trim() || el.tagName);
    const r = board.querySelector('.board-stage')!.getBoundingClientRect();
    return {
      dock: shown(board.querySelector('.board-dock')),
      grip: shown(board.querySelector('.board-resize-grip')),
      title: shown(board.querySelector('.board-title')),
      controls,
      stage: { x: r.left, y: r.top, w: r.width, h: r.height },
    };
  }, lib.board);

/** Waits until the dock (or the grip) has faded to `opacity`. */
const settles = (part: 'dock' | 'grip', opacity: number, on: Page = page) =>
  waitFor(
    on,
    ([id, sel, o]) => {
      let v = 1;
      for (
        let e: Element | null = document.querySelector(`[data-block="${id}"] ${sel}`);
        e;
        e = e.parentElement
      )
        v *= Number(getComputedStyle(e).opacity);
      return Math.abs(v - o) < 0.01;
    },
    [lib.board, part === 'dock' ? '.board-dock' : '.board-resize-grip', opacity] as const,
    5_000,
  );

/** A point beside the page, off the board: the main pane's left edge at the board's height. */
async function offBoard(on: Page = page) {
  return on.evaluate((id) => {
    const pane = document.querySelector('.main-scroll')!.getBoundingClientRect();
    const stage = document
      .querySelector(`[data-block="${id}"] .board-stage`)!
      .getBoundingClientRect();
    return { x: pane.left + 6, y: Math.min(stage.top + stage.height / 2, innerHeight - 20) };
  }, lib.board);
}

/** A point of bare canvas on the board: its top right, clear of the texts and the dock. */
const bareCanvas = (l: Look) => ({ x: l.stage.x + l.stage.w - 60, y: l.stage.y + 30 });

describe('with a mouse, at 1440 px', () => {
  beforeAll(async () => {
    web = await startWeb({ prefs: CLIPBOARD_PREFS });
    page = await web.open(`#/c/${lib.ids.Workshop}`);
    await page.setViewport({ width: 1440, height: 900 });
    await signIn(page, lib.user);
    await openBoard(page);
  }, 120_000);

  afterAll(async () => {
    await web?.close();
    web = undefined;
  });

  test('at rest the board shows its drawing only', async () => {
    const away = await offBoard();
    await moveTo(page, away.x, away.y);
    // Well past every fade (120 ms).
    await pause(600);
    const l = await look();
    expect(l).toMatchObject({ dock: 0, grip: 0, title: 0, controls: [] });
    // The drawing is there: Excalidraw drew the board's texts.
    expect(await page.$(`[data-block="${lib.board}"] canvas.static`)).not.toBeNull();
  });

  test('a stepped pointer onto the board shows the dock, and it goes when the pointer leaves', async () => {
    const l = await look();
    await moveTo(page, l.stage.x + l.stage.w / 2, l.stage.y + l.stage.h / 2);
    await settles('dock', 1);
    const shown = await look();
    expect(shown.controls).toEqual(
      expect.arrayContaining(['Select', 'Note', 'Add from collection', 'Open full screen']),
    );
    // The height pill waits for the bottom edge.
    expect(shown.grip).toBe(0);
    const away = await offBoard();
    await moveTo(page, away.x, away.y);
    await settles('dock', 0);
  });

  test('Tab into the board shows the dock', async () => {
    // From the page's title, forward with Tab until the focus is on the board.
    await press(page, '[aria-label="Collection name"]');
    await pause(400);
    expect((await look()).dock).toBe(0);
    let on = false;
    for (let i = 0; i < 40 && !on; i++) {
      await page.keyboard.press('Tab');
      on = await page.evaluate(
        (id) => document.activeElement?.closest(`[data-block="${id}"] .board-shell`) != null,
        lib.board,
      );
    }
    expect(on).toBe(true);
    await settles('dock', 1);
    // The pointer is away all along: the focus did it.
    const away = await offBoard();
    expect(
      await page.evaluate(
        ({ x, y }) => document.elementFromPoint(x, y)?.closest('[data-block-kind="board"]') == null,
        away,
      ),
    ).toBe(true);
  });

  test('the dock stays while drawing, and while the pen is on; a press elsewhere puts it down', async () => {
    const l = await look();
    const start = bareCanvas(l);
    // Into the board on bare canvas, then the pen.
    await moveTo(page, start.x, start.y);
    await page.mouse.click(start.x, start.y);
    await page.keyboard.press('p');
    // A stroke, one move a frame; the dock is looked at halfway.
    const from = { x: l.stage.x + l.stage.w - 360, y: l.stage.y + l.stage.h - 160 };
    const to = { x: l.stage.x + l.stage.w - 140, y: l.stage.y + l.stage.h - 120 };
    await moveTo(page, from.x, from.y);
    await page.mouse.down();
    let mid = -1;
    for (let i = 1; i <= 16; i++) {
      await page.mouse.move(
        from.x + ((to.x - from.x) * i) / 16,
        from.y + ((to.y - from.y) * i) / 16,
      );
      await nextFrame(page);
      if (i === 8) mid = (await look()).dock;
    }
    await page.mouse.up();
    expect(mid).toBe(1);
    // The pointer leaves; the pen is still on, the board still in use: the dock stays.
    const away = await offBoard();
    await moveTo(page, away.x, away.y);
    await pause(300);
    expect((await look()).dock).toBe(1);
    // A press elsewhere on the page (the pane's edge, beside the page): the board is put down.
    await page.mouse.click(away.x, away.y);
    await settles('dock', 0);
    expect(await page.$('.board-sel')).toBeNull();
    // Back to Select from the dock (a press on the board would draw), and the stroke undone.
    await press(page, `[data-block="${lib.board}"] .board-dock [data-tool="selection"]`);
    await page.keyboard.down(MOD);
    await page.keyboard.press('KeyZ');
    await page.keyboard.up(MOD);
  });

  test('a selection holds the dock until the board is put down', async () => {
    await press(page, `[data-block="${lib.board}"] .board-dock [data-tool="selection"]`);
    const l = await look();
    // A text of the board's: the middle group's header, where the seed put it (clear of the
    // title at the top left, which shows while the pointer is over a named board).
    const els = (await stack.select('page_blocks', {
      parent_id: `eq.${lib.board}`,
      kind: 'eq.node',
    })) as {
      block_props: { el: { id: string; x: number; y: number; width: number; height: number } };
    }[];
    const head = els.map((r) => r.block_props.el).find((e) => e.id === 'seed-4-0')!;
    const at = await page.evaluate(
      ([id, e]) => {
        const board = document.querySelector(`[data-block="${id}"]`)!;
        const m = /scale\(([-\d.e]+)\)\s*translate\(([-\d.e]+)px,\s*([-\d.e]+)px\)/.exec(
          board.querySelector<HTMLElement>('.board-under')!.style.transform,
        )!;
        const [zoom, sx, sy] = [Number(m[1]), Number(m[2]), Number(m[3])];
        const canvas = board.querySelector('.board-canvas')!.getBoundingClientRect();
        return {
          x: canvas.left + (e.x + e.width / 2 + sx) * zoom,
          y: canvas.top + (e.y + e.height / 2 + sy) * zoom,
        };
      },
      [lib.board, head] as const,
    );
    expect(at.y).toBeGreaterThan(l.stage.y);
    await moveTo(page, at.x, at.y);
    await page.mouse.click(at.x, at.y);
    await waitFor(
      page,
      () => document.querySelector('.board-sel[data-count="1"]') !== null,
      undefined,
    );
    const away = await offBoard();
    await moveTo(page, away.x, away.y);
    await pause(300);
    expect((await look()).dock).toBe(1);
    await page.mouse.click(away.x, away.y);
    await settles('dock', 0);
    expect(await page.$('.board-sel')).toBeNull();
  });

  test('the height pill shows on hover of the bottom edge, anywhere along it; Tab reaches it', async () => {
    const away = await offBoard();
    await moveTo(page, away.x, away.y);
    await settles('grip', 0);
    const l = await look();
    // The edge under the frame, near its left end (not the middle, where the pill sits).
    const edge = { x: l.stage.x + 80, y: l.stage.y + l.stage.h + 8 };
    await moveTo(page, edge.x, edge.y);
    await settles('grip', 1);
    expect(
      await page.evaluate(
        ({ x, y }) => getComputedStyle(document.elementFromPoint(x, y)!).cursor,
        edge,
      ),
    ).toBe('ns-resize');
    await moveTo(page, away.x, away.y);
    await settles('grip', 0);
    // The keyboard: from bare canvas on the board, Tab on until the handle has the focus.
    const start = bareCanvas(l);
    await moveTo(page, start.x, start.y);
    await page.mouse.click(start.x, start.y);
    await moveTo(page, away.x, away.y);
    let on = false;
    for (let i = 0; i < 30 && !on; i++) {
      await page.keyboard.press('Tab');
      on = await page.evaluate(
        () => document.activeElement?.getAttribute('aria-label') === 'Board height',
      );
    }
    expect(on).toBe(true);
    await settles('grip', 1);
    const height = async () =>
      (
        (await stack.select('page_blocks', { id: `eq.${lib.board}` })) as {
          block_props: { height?: number };
        }[]
      )[0].block_props.height;
    const was = (await height()) ?? 480;
    await page.keyboard.press('ArrowDown');
    expect(await poll(height, (h) => h === was + 40, 20_000)).toBe(was + 40);
    await page.keyboard.press('ArrowUp');
    expect(await poll(height, (h) => h === was, 20_000)).toBe(was);
  });

  test('a picture pasted on the board is refused in the app’s toast, not Excalidraw’s', async () => {
    const l = await look();
    const start = bareCanvas(l);
    await moveTo(page, start.x, start.y);
    await page.mouse.click(start.x, start.y);
    // A real ⌘V of a PNG put on the system clipboard (Firefox's async clipboard test prefs).
    await page.evaluate(async () => {
      const c = document.createElement('canvas');
      c.width = 8;
      c.height = 8;
      c.getContext('2d')!.fillRect(0, 0, 8, 8);
      const png = await new Promise<Blob>((resolve) => c.toBlob((b) => resolve(b!), 'image/png'));
      await navigator.clipboard.write([new ClipboardItem({ 'image/png': png })]);
    });
    await page.keyboard.down(MOD);
    await page.keyboard.press('KeyV');
    await page.keyboard.up(MOD);
    await waitFor(
      page,
      () =>
        [...document.querySelectorAll('[role="status"]')].some(
          (e) =>
            e.textContent === 'Save the picture to Saver first' &&
            e.closest('[data-block-kind="board"]') === null,
        ),
      undefined,
    );
    expect(
      await page.evaluate(() =>
        [...document.querySelectorAll('.excalidraw .Toast')].some(
          (e) => e.getBoundingClientRect().width > 0,
        ),
      ),
    ).toBe(false);
  });

  test('text pasted on the board stays on the board: a note, not the capture field', async () => {
    // Found while testing (round 3): the library's paste-to-capture took a paste on the board too,
    // filled the capture field and moved the focus there.
    const l = await look();
    const start = bareCanvas(l);
    await moveTo(page, start.x, start.y);
    await page.mouse.click(start.x, start.y);
    await realPaste(page, 'Bring the long level');
    const notes = await poll(
      async () =>
        (
          (await stack.select('page_blocks', {
            parent_id: `eq.${lib.board}`,
            kind: 'eq.node',
          })) as { block_props: { el: { originalText?: string } } }[]
        ).filter((r) => r.block_props.el.originalText === 'Bring the long level'),
      (list) => list.length > 0,
      20_000,
    );
    expect(notes).toHaveLength(1);
    expect(
      await page.evaluate(() => ({
        onBoard: document.activeElement?.closest('[data-block-kind="board"]') != null,
        capture: [...document.querySelectorAll<HTMLTextAreaElement>('.capture-field')].map(
          (f) => f.value,
        ),
      })),
    ).toMatchObject({
      onBoard: true,
      capture: expect.not.arrayContaining(['Bring the long level']),
    });
    // The note goes again (⌘Z on the board).
    await page.keyboard.down(MOD);
    await page.keyboard.press('KeyZ');
    await page.keyboard.up(MOD);
  });
});

describe('on a touch screen, at 390 px', () => {
  let phone: Page;

  beforeAll(async () => {
    // A coarse pointer that cannot hover (Firefox's pointer capability prefs: 1 = coarse).
    web = await startWeb({
      prefs: { 'ui.primaryPointerCapabilities': 1, 'ui.allPointerCapabilities': 1 },
    });
    phone = await web.open(`#/c/${lib.ids.Workshop}`);
    await phone.setViewport({ width: 1280, height: 900 });
    await signIn(phone, lib.user);
    await phone.setViewport({ width: 390, height: 844 });
    // The pointer into the narrower window first: a move in steps starts where it was, off it now.
    await phone.mouse.move(195, 120);
    await openBoard(phone);
  }, 120_000);

  afterAll(async () => {
    await web?.close();
    web = undefined;
  });

  test('at rest only "Tap to edit the board" shows; the dock comes after the tap', async () => {
    expect(
      await phone.evaluate(() => ({
        hover: matchMedia('(hover: none)').matches,
        coarse: matchMedia('(pointer: coarse)').matches,
      })),
    ).toEqual({ hover: true, coarse: true });
    await phone.evaluate((id) => {
      document.querySelector(`[data-block="${id}"]`)?.scrollIntoView({ block: 'center' });
    }, lib.board);
    await pause(600);
    const before = await look(phone);
    expect(before).toMatchObject({ dock: 0, grip: 0, controls: ['Tap to edit the board'] });
    // The tap, on the chip.
    const chip = await aimAt(phone, {
      selector: `[data-block="${lib.board}"] button[aria-label="Tap to edit the board"]`,
    });
    await phone.touchscreen.tap(chip.x, chip.y);
    await settles('dock', 1, phone);
    const after = await look(phone);
    expect(after.controls).toEqual(expect.arrayContaining(['Select', 'Note', 'More tools']));
    expect(after.controls).not.toContain('Tap to edit the board');
    expect(after.grip).toBe(1);
  });
});
