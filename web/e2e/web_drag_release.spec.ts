// e2e:web_drag_release (d2-drag, 2026-12-01; the user: "Go through the code its buggy."). After
// any drag on a collection page, every card's hover bar comes back and the cursor is normal, with
// no reload. Before, a hold of about 700 ms, a quick slide and the release could leave the page in
// its drag state: html[data-card-drag] set (the cursor a grab, every hover bar down), the dragged
// card a blank placeholder and the page's height held, until a reload; Escape did nothing. dnd-kit
// reports a drag's end only once it has drawn its start, and Chrome hands a held, idle page's
// queued move over with the release in one go, so the release beat that draw (PageDnd UnheardEnd).
// Firefox hands them over one by one, so there the slide passes either way; it runs in both.
//
// Every gesture is a real pointer: Puppeteer's mouse over WebDriver BiDi in Firefox at DPR 1 and
// over CDP in Chrome at DPR 2 (headless; HEADFUL=1 shows both windows), stepped moves one a frame,
// real keys. A selection's lifted sheets are measured and drawn mid-drag (LOOK shots under
// E2E_OUT), light and dark, on a product's catalog card (V1g).
import { existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { launchFirefox, type Firefox } from '@saver/extension/e2e/firefox';
import { uuid7 } from '@saver/extension/sync/hlc';
import { TestStack } from '@saver/extension/sync/testing/stack';
import puppeteer, { type Browser, type Page } from 'puppeteer-core';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  aimAt,
  hover,
  MOD,
  moveTo,
  nextFrame,
  ORIGIN,
  poll,
  signIn,
  startWeb,
  synced,
  waitFor,
  type WebHarness,
} from './harness';
import { seedTree } from './nested';
import { seedLibrary, type Seeded } from './seed';

const stack = new TestStack();
let seeded: Seeded;
let web: WebHarness | undefined;
let chrome: Browser | undefined;
/** A Firefox whose system theme is dark, for the dark look (BiDi can't emulate the scheme). */
let darkFox: Firefox | undefined;
let chromeProfile: string | undefined;
let ids: Record<string, string>;
const pages: Partial<Record<Kind | 'darkFox', Page>> = {};
type Kind = 'firefox' | 'chrome';

/** Bedroom's own notes, beside its pictures, a product and a saved page: rows of cards. */
const NOTES = ['Oak stool', 'Wool rug', 'Clay jug', 'Linen throw', 'Cane chair', 'Tin box'];
const PRODUCT = 'Linen curtain, oat';
const LAMP = 'Brass reading lamp';
const PLANT = 'Monstera by the window';
const OUT = process.env.E2E_OUT;

const MAC_CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
/** Chrome's binary: $CHROME_BIN, then the macOS default, then google-chrome or chromium on PATH. */
function chromePath(): string {
  if (process.env.CHROME_BIN) return process.env.CHROME_BIN;
  if (process.platform === 'darwin' && existsSync(MAC_CHROME)) return MAC_CHROME;
  for (const name of ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser'])
    try {
      return execFileSync('which', [name], { encoding: 'utf8' }).trim();
    } catch {
      // the next name
    }
  throw new Error('Chrome not found: install Chrome, or set CHROME_BIN.');
}

beforeAll(async () => {
  seeded = await seedLibrary(stack, 'web-drag-release');
  ids = await seedTree(seeded);
  const { account } = seeded;
  for (const ref of ['lamp', 'rug', 'plant', 'product', 'bookmark'])
    await account.addToCollection(seeded.ids[ref], ids.bed);
  for (const title of NOTES) {
    const id = uuid7();
    await account.write('items', id, { type: 'note', title });
    await account.editNote(id, `${title}, by the bed.`);
    await account.addToCollection(id, ids.bed);
  }
  await account.sync();
  web = await startWeb({ prefs: { 'ui.systemUsesDarkTheme': 0 } });
  pages.firefox = await web.open(`#/c/${ids.bed}`);
  await pages.firefox.setViewport({ width: 1280, height: 900 });
  await signIn(pages.firefox, seeded.user);
  await synced(pages.firefox);
  chromeProfile = mkdtempSync(join(tmpdir(), 'saver-chrome-'));
  chrome = await puppeteer.launch({
    executablePath: chromePath(),
    headless: process.env.HEADFUL !== '1',
    userDataDir: chromeProfile,
    defaultViewport: { width: 1280, height: 900, deviceScaleFactor: 2 },
    args: ['--no-first-run', '--no-default-browser-check', '--window-size=1280,1000'],
  });
  pages.chrome = await chrome.newPage();
  await pages.chrome.goto(`${ORIGIN}/#/c/${ids.bed}`);
  await signIn(pages.chrome, seeded.user);
  await synced(pages.chrome);
}, 600_000);

afterAll(async () => {
  await chrome?.close().catch(() => undefined);
  await darkFox?.close().catch(() => undefined);
  if (chromeProfile) rmSync(chromeProfile, { recursive: true, force: true });
  await web?.close();
  if (seeded) await stack.deleteUser(seeded.user.id).catch(() => undefined);
});

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const cardSel = (title: string) => `[data-page] [data-cell] [data-item][aria-label="${title}"]`;
/** Where a person presses a card: on it, not on its hover bar. */
const onCard = (title: string) => ({ selector: cardSel(title), avoid: '[data-card-bar]' });

/** Bedroom's page from a fresh load, its cards drawn and still. */
async function openBedroom(page: Page) {
  await page.goto('about:blank');
  await page.goto(`${ORIGIN}/#/c/${ids.bed}`);
  await waitFor(page, (s) => document.querySelector(s) !== null, cardSel(PRODUCT), 30_000);
  await waitFor(
    page,
    () =>
      [...document.querySelectorAll<HTMLImageElement>('[data-page] img')].every((i) => i.complete),
    undefined,
    20_000,
  );
  await pause(600);
}

/** What is left of a drag: the root's attribute, placeholders, the held height, a lifted card. */
const leftover = (page: Page) =>
  page.evaluate(() => ({
    root: document.documentElement.hasAttribute('data-card-drag'),
    placeholders: document.querySelectorAll('[data-page] [data-moving]').length,
    held: document.querySelector<HTMLElement>('.page-root')?.style.minHeight ?? '',
    lifted: document.querySelector('[data-lifted]') !== null,
  }));
const AT_REST = { root: false, placeholders: 0, held: '', lifted: false };

/** The page's cards in the order shown. */
const order = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll('[data-page] [data-cell]')].map((c) =>
      c.getAttribute('data-cell'),
    ),
  );

/** A point off the page that takes no drop: the window's edge, not a sidebar row. */
const offPage = (page: Page) =>
  page.evaluate(() => {
    const spots = [
      [4, innerHeight - 6],
      [innerWidth - 4, innerHeight - 6],
      [4, innerHeight / 2],
      [innerWidth - 4, 6],
    ];
    for (const [x, y] of spots) {
      const el = document.elementFromPoint(x, y);
      if (el && !el.closest('[data-page], [data-drop-key], a, button')) return { x, y };
    }
    throw new Error('no spot off the page that takes no drop');
  });

/** Moves in steps from where the pointer is to (x, y), one move a frame, as a hand's do. */
async function travel(page: Page, from: { x: number; y: number }, to: { x: number; y: number }) {
  const steps = 14;
  for (let i = 1; i <= steps; i++) {
    await page.mouse.move(
      from.x + ((to.x - from.x) * i) / steps,
      from.y + ((to.y - from.y) * i) / steps,
    );
    await nextFrame(page);
  }
}

/**
 * The page at rest, as a person finds it: another card hovered with a real pointer shows its
 * hover bar (opacity 1 once it has faded in) and the cursor over it is not a grab.
 */
async function hoverAnother(page: Page, title: string) {
  const at = await hover(page, onCard(title));
  return poll(
    () =>
      page.evaluate(
        (s, p) => {
          const card = document.querySelector(s)!.closest('[data-cell]')!;
          const bar = card.querySelector('[data-card-bar]');
          return {
            bar: bar ? getComputedStyle(bar).opacity : 'no bar',
            cursor: getComputedStyle(document.elementFromPoint(p.x, p.y)!).cursor,
          };
        },
        cardSel(title),
        at,
      ),
    (v) => v.bar === '1',
    3000,
  );
}

const HELD = 700;

/** Press on the card and hold it still, as before a long press. */
async function grab(page: Page, title: string) {
  const at = await aimAt(page, onCard(title));
  await moveTo(page, at.x, at.y);
  await page.mouse.down();
  await pause(HELD);
  return at;
}

describe.each(['firefox', 'chrome'] as const)('in %s', (kind) => {
  const pg = () => pages[kind]!;

  test('a hold, steps off the page and back onto it, the release: the page is at rest', async () => {
    const page = pg();
    await openBedroom(page);
    const from = await grab(page, NOTES[2]);
    const off = await offPage(page);
    const back = await aimAt(page, onCard(NOTES[5]));
    try {
      await travel(page, from, off);
      expect((await leftover(page)).root).toBe(true);
      await travel(page, off, back);
    } finally {
      await page.mouse.up();
    }
    await pause(800);
    expect(await leftover(page)).toEqual(AT_REST);
    expect(await hoverAnother(page, PLANT)).toEqual({
      bar: '1',
      cursor: expect.not.stringMatching(/grab/),
    });
  });

  test('a hold, steps off the page, the release there: the page is at rest, nothing moved', async () => {
    const page = pg();
    await openBedroom(page);
    const before = await order(page);
    const from = await grab(page, NOTES[1]);
    const off = await offPage(page);
    try {
      await travel(page, from, off);
    } finally {
      await page.mouse.up();
    }
    await pause(800);
    expect(await leftover(page)).toEqual(AT_REST);
    expect(await order(page)).toEqual(before);
    expect(await hoverAnother(page, LAMP)).toEqual({
      bar: '1',
      cursor: expect.not.stringMatching(/grab/),
    });
  });

  test('Escape mid-drag, then the release: the page is at rest, nothing moved', async () => {
    const page = pg();
    await openBedroom(page);
    const before = await order(page);
    const from = await grab(page, NOTES[0]);
    const off = await offPage(page);
    const back = await aimAt(page, onCard(NOTES[4]));
    try {
      await travel(page, from, off);
      await travel(page, off, back);
      expect((await leftover(page)).root).toBe(true);
      await page.keyboard.press('Escape');
      await travel(page, back, { x: back.x + 30, y: back.y + 20 });
    } finally {
      await page.mouse.up();
    }
    await pause(800);
    expect(await leftover(page)).toEqual(AT_REST);
    expect(await order(page)).toEqual(before);
    expect(await hoverAnother(page, PLANT)).toEqual({
      bar: '1',
      cursor: expect.not.stringMatching(/grab/),
    });
  });

  test('a hold, then a slide past the drag threshold and the release at once', async () => {
    // A press that slides 9 px as it lets go: the move that starts the drag and the release come
    // together. In Chrome this left the page stuck in its drag state every time (red before).
    const page = pg();
    await openBedroom(page);
    const before = await order(page);
    const from = await grab(page, NOTES[3]);
    await Promise.all([page.mouse.move(from.x + 9, from.y + 3), page.mouse.up()]);
    await pause(800);
    expect(await leftover(page)).toEqual(AT_REST);
    expect(await order(page)).toEqual(before);
    expect(await hoverAnother(page, LAMP)).toEqual({
      bar: '1',
      cursor: expect.not.stringMatching(/grab/),
    });
  });

  test("a lifted selection's sheets have its catalog card's corners, light and dark", async () => {
    for (const theme of ['light', 'dark'] as const) {
      const page = await themed(kind, theme);
      await openBedroom(page);
      // A selection of two, by real ⌘-clicks: a note and the product.
      await page.keyboard.down(MOD);
      for (const title of [NOTES[0], PRODUCT]) {
        const at = await aimAt(page, onCard(title));
        await moveTo(page, at.x, at.y);
        await page.mouse.click(at.x, at.y);
      }
      await page.keyboard.up(MOD);
      expect(await selected(page)).toEqual([NOTES[0], PRODUCT].sort());
      const from = await aimAt(page, onCard(PRODUCT));
      await moveTo(page, from.x, from.y);
      await page.mouse.down();
      let corners: { frame: string[]; sheets: string[][]; card: string } | null = null;
      try {
        await travel(page, from, { x: from.x + 80, y: from.y + 60 });
        // Mid-lift: the sheets are there as the card rises.
        if (OUT) await shoot(page, `lift-${kind}-${theme}-mid.png`);
        await poll(
          () => page.evaluate(() => document.querySelectorAll('.page-lifted-sheet').length),
          (n) => n === 2,
          3000,
        );
        await pause(500);
        corners = await page.evaluate(() => {
          const radii = (el: Element) => {
            const s = getComputedStyle(el);
            return [
              s.borderTopLeftRadius,
              s.borderTopRightRadius,
              s.borderBottomRightRadius,
              s.borderBottomLeftRadius,
            ];
          };
          const frame = document.querySelector('.page-lifted-card .card-frame');
          const card = document.querySelector(
            '[data-page] [data-cell] .card-frame:not(.catalog-frame)',
          );
          if (!frame || !card) return null;
          return {
            frame: radii(frame),
            sheets: [...document.querySelectorAll('.page-lifted-sheet')].map(radii),
            card: getComputedStyle(card).borderTopLeftRadius,
          };
        });
        if (OUT) await shoot(page, `lift-${kind}-${theme}-rest.png`);
        await page.keyboard.press('Escape');
      } finally {
        await page.mouse.up();
      }
      expect(corners, 'a lifted catalog card and a card on the page').not.toBeNull();
      // The catalog card is rounder than a card, and both sheets have its corners.
      expect(parseFloat(corners!.frame[0])).toBeGreaterThan(parseFloat(corners!.card));
      expect(corners!.sheets).toEqual([corners!.frame, corners!.frame]);
      await pause(500);
      expect(await leftover(page)).toEqual(AT_REST);
      await page.keyboard.press('Escape');
    }
  });
});

/** The titles of the selected cards on the page. */
const selected = (page: Page) =>
  page.evaluate(() =>
    [...document.querySelectorAll('[data-page] [data-item][aria-selected="true"]')]
      .map((c) => c.getAttribute('aria-label') ?? '')
      .sort(),
  );

/** A signed-in page in that browser and theme: Chrome emulates it, Firefox has a dark twin. */
async function themed(kind: Kind, theme: 'light' | 'dark'): Promise<Page> {
  if (kind === 'chrome') {
    await pages.chrome!.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: theme }]);
    return pages.chrome!;
  }
  if (theme === 'light') return pages.firefox!;
  if (!pages.darkFox) {
    darkFox = await launchFirefox({ extraPrefsFirefox: { 'ui.systemUsesDarkTheme': 1 } });
    const page = await darkFox.browser.newPage();
    await page.setViewport({ width: 1280, height: 900 });
    await page.goto(`${ORIGIN}/#/c/${ids.bed}`);
    await signIn(page, seeded.user);
    await synced(page);
    pages.darkFox = page;
  }
  return pages.darkFox;
}

/** A picture of the lifted card and the cards around it (LOOK evidence, not the test). */
async function shoot(page: Page, name: string) {
  const box = await page.evaluate(() => {
    const r = document.querySelector('[data-lifted]')?.getBoundingClientRect();
    return r ? { x: r.left - 40, y: r.top - 40, width: r.width + 80, height: r.height + 80 } : null;
  });
  if (!box || !OUT) return;
  const dir = join(OUT, '..', 'shots');
  mkdirSync(dir, { recursive: true });
  // Within the viewport: a capture beyond it resizes Chrome's view, and a resize ends a drag.
  await page.screenshot({
    path: join(dir, name) as `${string}.png`,
    captureBeyondViewport: false,
    clip: {
      x: Math.max(0, box.x),
      y: Math.max(0, box.y),
      width: box.width,
      height: box.height,
    },
  });
}
