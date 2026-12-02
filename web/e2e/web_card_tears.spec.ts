// e2e:web_card_tears (round 3, v1-cards; the user, 2026-12-01: "There are a lot of little visual
// tears over the cards image when interacted with. Go through the code its buggy. Likely in other
// places too."). Every face and look, with light pictures (seed_cards.ts), in Chrome at DPR 2 and
// in Firefox at DPR 1, light and dark. Each card is taken through what a person does to it, with
// real pointer moves in steps and real presses: at rest, the lift paused at 30% and 60%, hovered,
// a bar button hovered and left, pressed, the ⓘ flip paused at 25% and 50%, flipped, and leaving
// paused at 30%. Transitions are paused and sought (card_tears.ts), never slowed.
//
// On every shot: no leak past the frame's rounded clip, no gap where the frame's ground shows
// inside a face that covers it, the bar's box clear of words, the select circle, the saved date and
// any picture edge (±4 px); in Chrome, no drawing layer inside a resting card and at most 2 inside
// a hovered one. The flip's turn (V1f) waits for the user's answer to D-1: its mid-turn plate is
// pinned by a `test.fails` below until the crossfade lands.
import { mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { launchFirefox, type Firefox } from '@saver/extension/e2e/firefox';
import { TestStack } from '@saver/extension/sync/testing/stack';
import puppeteer, { type Browser, type CDPSession, type Page } from 'puppeteer-core';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import {
  chromePath,
  geometry,
  layers,
  pause,
  pickCards,
  pixels,
  release,
  seek,
  watchLayers,
  type CardPick,
} from './card_tears';
import {
  ORIGIN,
  hover,
  moveTo,
  signIn,
  startWeb,
  synced,
  waitFor,
  type WebHarness,
} from './harness';
import { CARD_FACES, seedCards, type CardLibrary } from './seed_cards';

const stack = new TestStack();
const OUT = join(process.env.E2E_OUT ?? join(tmpdir(), 'saver-e2e'), 'card-tears');
let seeded: CardLibrary;
let web: WebHarness | undefined;
let darkFox: Firefox | undefined;
let chrome: Browser | undefined;
let chromeProfile: string | undefined;

type Combo = { browser: 'chrome' | 'firefox'; theme: 'light' | 'dark' };
/** All four by default; TEARS_COMBOS="chrome-dark,firefox-light" runs some (a look while fixing). */
const COMBOS: Combo[] = (
  [
    { browser: 'chrome', theme: 'dark' },
    { browser: 'chrome', theme: 'light' },
    { browser: 'firefox', theme: 'dark' },
    { browser: 'firefox', theme: 'light' },
  ] as Combo[]
).filter(
  (c) =>
    !process.env.TEARS_COMBOS ||
    process.env.TEARS_COMBOS.split(',').includes(`${c.browser}-${c.theme}`),
);

interface ShotResult {
  card: string;
  state: string;
  leak: number;
  gap: number;
  leakAt: Record<string, number>;
  gapAt: Record<string, number>;
  geometry: string[];
  layers?: string[];
}
const results = new Map<string, ShotResult[]>();

beforeAll(async () => {
  seeded = await seedCards(stack, 'web-card-tears');
  web = await startWeb({ prefs: { 'ui.systemUsesDarkTheme': 0 } });
  darkFox = await launchFirefox({ extraPrefsFirefox: { 'ui.systemUsesDarkTheme': 1 } });
  chromeProfile = await mkdtemp(join(tmpdir(), 'saver-chrome-'));
  chrome = await puppeteer.launch({
    executablePath: chromePath(),
    headless: true,
    userDataDir: chromeProfile,
    defaultViewport: { width: 1440, height: 1000, deviceScaleFactor: 2 },
    args: ['--no-first-run', '--no-default-browser-check', '--hide-scrollbars'],
  });
}, 600_000);

afterAll(async () => {
  await chrome?.close().catch(() => undefined);
  if (chromeProfile) rmSync(chromeProfile, { recursive: true, force: true });
  await darkFox?.close().catch(() => undefined);
  await web?.close();
  if (seeded) await stack.deleteUser(seeded.user.id).catch(() => undefined);
});

/** A signed-in page for the combo, on Home. */
async function open(combo: Combo): Promise<Page> {
  let page: Page;
  if (combo.browser === 'chrome') {
    page = await chrome!.newPage();
    await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: combo.theme }]);
    await page.goto(`${ORIGIN}/`);
  } else if (combo.theme === 'light') {
    page = await web!.open();
  } else {
    page = await darkFox!.browser.newPage();
    await page.goto(`${ORIGIN}/`);
  }
  if (combo.browser === 'firefox') await page.setViewport({ width: 1440, height: 1000 });
  // The second Chrome page shares the first one's profile, so it is signed in already.
  await waitFor(
    page,
    () =>
      document.querySelector('nav[aria-label]') !== null ||
      document.querySelector('input[type="email"]') !== null ||
      [...document.querySelectorAll('button')].some(
        (b) => b.textContent?.trim() === 'Local test account',
      ),
    undefined,
    60_000,
  );
  if (!(await page.$('nav[aria-label]'))) await signIn(page, seeded.user);
  await synced(page);
  await waitFor(page, (t) => document.documentElement.dataset.theme === t, combo.theme);
  return page;
}

/** Waits until the main pane's pictures have loaded and nothing moves. */
async function settle(page: Page): Promise<void> {
  await waitFor(
    page,
    () => {
      const main = document.getElementById('library-main');
      if (!main || !main.querySelector('.card-host')) return false;
      const imgs = [...main.querySelectorAll('img')];
      const waiting = main.querySelector('[data-picture="waiting"]');
      const moving = document.getAnimations().some((a) => {
        const end = a.effect?.getComputedTiming().endTime;
        return a.playState === 'running' && typeof end === 'number' && Number.isFinite(end);
      });
      return !waiting && !moving && imgs.every((i) => i.complete);
    },
    undefined,
    60_000,
  );
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/**
 * Where the pointer rests away from every card: the sidebar's middle. Escape closes a tooltip a
 * pressed bar button keeps open while it has the focus, so it covers no card.
 */
async function away(page: Page): Promise<void> {
  await moveTo(page, 12, 500);
  await page.keyboard.press('Escape');
  await waitFor(page, () => !document.querySelector('[role="tooltip"]'), undefined);
}

/** Takes one card through the gestures; a failure names the card. */
async function runCard(...args: Parameters<typeof runSteps>): Promise<ShotResult[]> {
  try {
    return await runSteps(...args);
  } catch (e) {
    throw new Error(`${args[1].key}: ${String(e)}`, { cause: e });
  }
}

/** Takes one card through the gestures; one result per shot. */
async function runSteps(
  page: Page,
  pick: CardPick,
  chrome: { cdp: CDPSession; tree: Awaited<ReturnType<typeof watchLayers>> } | null,
  dir: string,
): Promise<ShotResult[]> {
  const out: ShotResult[] = [];
  const shot = async (state: string, opts: { geometry?: boolean; layers?: boolean } = {}) => {
    const px = await pixels(page, pick.sel, !pick.frameIsGround);
    const r: ShotResult = {
      card: pick.key,
      state,
      leak: px.leak,
      gap: px.gap,
      leakAt: px.leakAt,
      gapAt: px.gapAt,
      geometry: opts.geometry ? await geometry(page, pick.sel) : [],
    };
    if (opts.layers && chrome) r.layers = await layers(chrome.cdp, page, pick.sel, chrome.tree);
    out.push(r);
    if (r.leak || r.gap || r.geometry.length)
      writeFileSync(join(dir, `${pick.key.replace(/\W+/g, '-')}-${state}.png`), px.png);
  };
  // A point on the card's body, clear of its controls (a small card's bar covers its middle).
  const at = { selector: pick.sel, avoid: '[data-card-bar], [data-select-circle], .home-tag' };
  await reveal(page, pick.sel);
  await page.evaluate(
    (s) => document.querySelector(s)?.scrollIntoView({ block: 'center' }),
    pick.sel,
  );
  await away(page);
  await sleep(700);
  await shot('rest', { layers: true });
  // The lift, paused as the pointer arrives.
  await hover(page, at);
  const lift = await pause(page);
  for (const f of [0.3, 0.6]) {
    await seek(page, lift * f);
    await shot(`lift${f * 100}`);
  }
  await release(page);
  await sleep(500);
  await shot('hovered', { geometry: true, layers: true });
  // A bar button (ⓘ where the card flips), then off it again, after the saved date's 2 s.
  const button = `${pick.sel} [data-card-bar] ${pick.flips ? '[data-action="info"]' : 'button'}`;
  const hasBar = await page.evaluate((s) => document.querySelector(s) !== null, button);
  if (hasBar) {
    await hover(page, button);
    await sleep(700);
    await shot('button', { geometry: true });
  }
  await hover(page, at);
  await sleep(hasBar ? 1600 : 2300);
  await shot('off-button', { geometry: true });
  // A press on the card's body, held; then let go and close what the click opened.
  await page.mouse.down();
  await sleep(250);
  await shot('pressed');
  await page.mouse.up();
  await sleep(150);
  await page.keyboard.press('Escape');
  await waitFor(page, () => !document.querySelector('[role="dialog"][aria-modal]'), undefined);
  await page.keyboard.press('Escape');
  await hover(page, at);
  await sleep(400);
  if (pick.flips) {
    await hover(page, button);
    await page.mouse.down();
    await page.mouse.up();
    const turn = await pause(page);
    for (const f of [0.25, 0.5]) {
      await seek(page, turn * f);
      await shot(`flip${f * 100}`);
    }
    await release(page);
    await sleep(400);
    await shot('flipped', { geometry: true });
    // And back, with ⓘ again (the turn is V1f's, as above), before the card is left.
    await hover(page, button);
    await page.mouse.down();
    await page.mouse.up();
    const back = await pause(page);
    await seek(page, back * 0.5);
    await shot('unflip50');
    await release(page);
    await sleep(400);
  }
  // Leaving, paused 30% of the way.
  await moveTo(page, 12, 500, 6);
  const leave = await pause(page);
  if (leave > 0) {
    await seek(page, leave * 0.3);
    await shot('leave30');
  }
  await release(page);
  await sleep(300);
  return out;
}

/** The grid's scroller (the virtualized masonry draws the cards near the screen only). */
const scrollGrid = (page: Page, to: 'top' | 'next') =>
  page.evaluate((where) => {
    const scroller = document
      .querySelector('[role="listbox"]')
      ?.closest<HTMLElement>('.overflow-y-auto');
    if (!scroller) return true;
    if (where === 'top') scroller.scrollTop = 0;
    else scroller.scrollTop += scroller.clientHeight * 0.7;
    return scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 2;
  }, to);

/** One card per face over the whole grid, and the stack's top card. */
async function scan(page: Page): Promise<{ picks: CardPick[]; stackTop: string | null }> {
  const found = new Map<string, CardPick>();
  let stackTop: string | null = null;
  await scrollGrid(page, 'top');
  for (let i = 0; i < 40; i++) {
    await sleep(300);
    for (const p of await pickCards(page, CARD_FACES)) if (!found.has(p.key)) found.set(p.key, p);
    stackTop ??= await page.evaluate(
      () =>
        document.querySelector('.stack-card [data-item].card-host')?.getAttribute('data-item') ??
        null,
    );
    if (found.size === CARD_FACES.length && stackTop) break;
    if (await scrollGrid(page, 'next')) break;
  }
  await scrollGrid(page, 'top');
  return { picks: [...found.values()], stackTop };
}

/** Scrolls the grid until the card is drawn. */
async function reveal(page: Page, sel: string): Promise<void> {
  await scrollGrid(page, 'top');
  for (let i = 0; i < 40; i++) {
    if (await page.evaluate((s) => document.querySelector(s) !== null, sel)) return;
    if (await scrollGrid(page, 'next')) break;
    await sleep(250);
  }
  await waitFor(page, (s) => document.querySelector(s) !== null, sel);
}

const FLIP_MID = new Set(['flip25', 'flip50', 'unflip50']);

/** What fails on a shot (the flip's mid-turn gap is V1f's, pending D-1). */
function failures(r: ShotResult): string[] {
  const f: string[] = [];
  if (r.leak) f.push(`${r.card} ${r.state}: leak ${r.leak} ${JSON.stringify(r.leakAt)}`);
  if (r.gap && !FLIP_MID.has(r.state))
    f.push(`${r.card} ${r.state}: gap ${r.gap} ${JSON.stringify(r.gapAt)}`);
  for (const g of r.geometry) f.push(`${r.card} ${r.state}: ${g}`);
  if (r.layers) {
    const budget = r.state === 'rest' ? 0 : 2;
    if (r.layers.length > budget)
      f.push(`${r.card} ${r.state}: ${r.layers.length} layers (${r.layers.join('; ')})`);
  }
  return f;
}

describe.each(COMBOS)('$browser $theme', (combo) => {
  test('cards show no tear at rest, lifting, hovered, pressed, flipped or leaving', async () => {
    const name = `${combo.browser}-dpr${combo.browser === 'chrome' ? 2 : 1}-${combo.theme}`;
    const dir = join(OUT, name);
    mkdirSync(dir, { recursive: true });
    const page = await open(combo);
    const session = combo.browser === 'chrome' ? await page.createCDPSession() : null;
    const cdp = session ? { cdp: session, tree: await watchLayers(session) } : null;
    const all: ShotResult[] = [];
    try {
      expect(await page.evaluate(() => devicePixelRatio)).toBe(combo.browser === 'chrome' ? 2 : 1);
      await settle(page);
      const { picks, stackTop } = await scan(page);
      expect(picks.map((p) => p.key).sort()).toEqual([...CARD_FACES].sort());
      expect(stackTop).not.toBeNull();
      picks.push({
        key: 'stack',
        sel: `.stack-card [data-item="${stackTop}"].card-host`,
        frameIsGround: false,
        flips: false,
        stack: true,
      });
      for (const pick of picks) {
        const t0 = Date.now();
        all.push(...(await runCard(page, pick, cdp, dir)));
        if (process.env.TEARS_TIMES) console.log(name, pick.key, Date.now() - t0, 'ms');
      }
      // The collection page: its feature card and its pinned tile.
      await page.goto(`${ORIGIN}/#/c/${seeded.desk}`);
      await settle(page);
      for (const pick of [
        {
          key: 'feature',
          sel: `[data-item="${seeded.ids.feature}"].card-host`,
          frameIsGround: false,
          flips: false,
          stack: false,
        },
        {
          key: 'pinned',
          sel: '[data-pins] .home-pin',
          frameIsGround: false,
          flips: false,
          stack: false,
        },
      ]) {
        await waitFor(page, (s) => document.querySelector(s) !== null, pick.sel);
        all.push(...(await runCard(page, pick, cdp, dir)));
      }
    } finally {
      results.set(name, all);
      writeFileSync(join(dir, 'report.json'), JSON.stringify(all, null, 1));
      await page.close().catch(() => undefined);
    }
    const failed = all.flatMap(failures);
    writeFileSync(join(dir, 'failures.txt'), failed.join('\n'));
    expect(failed).toEqual([]);
  }, 900_000);
});

// V1f (D-1): the ⓘ flip turns the face inside a still frame, so mid-turn the frame's ground shows
// round it as an empty plate. Pinned here until the user's answer lands (the recommended 120 ms
// crossfade has no turn); then this fails, and `.fails` comes off.
test.fails('the ⓘ flip shows no empty plate mid-turn (V1f, pending D-1)', () => {
  const mid = [...results.values()].flat().filter((r) => FLIP_MID.has(r.state));
  expect(mid.length).toBeGreaterThan(0);
  expect(mid.filter((r) => r.gap > 0).map((r) => `${r.card} ${r.state}: gap ${r.gap}`)).toEqual([]);
});
