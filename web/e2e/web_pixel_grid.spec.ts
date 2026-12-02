// e2e:web_pixel_grid (round 3, v2-grid; the user, 2026-12-01: "There are a lot of little visual
// tears over the cards image when interacted with ... Likely in other places too."): every card
// sits on whole device pixels, so no edge or clip of it is resampled. A card a fraction of a pixel
// off the grid has every edge, rounded clip and composited layer antialiased (the tears
// investigation: `.main-pane`'s 3.2vw padding put every card at x + 0.078 at 1440 px, and the
// text above a grid put it at y + 0.2).
//
// Routes: Home, #/type/bookmarks (website cards with light pictures, the user's crop), seed_journeys'
// Flat (rows of 1, 2 and 8 cards under their titles, the lone one a feature card) and "Sheet" (a
// page of its own colour, a paragraph above a row, which goes edge to edge on a phone). Widths:
// the user's Mac widths (1728, 1512 and a window one wider), 1440, 1366, 1280, 1024, the phone
// band of the sheet (767, 600), 390, and 2001 (past the main pane's 1720 px, an odd margin).
// DPR 1 and 2, in Firefox and in Chrome; Chrome in dark too (the user's setup). For each:
//   - every `.card-frame` rect times the DPR is a whole number, ±0.01;
//   - the main pane, its content edge and the page document start on whole pixels.
// Also with a card hovered (lifted), and after a real wheel scroll.
//
// Not measured: a card that is turned (the Pile's ±4° cards, a stack's prints) has no whole box by
// design, so it is counted and left out. A pressed card is scaled (--press-scale) for as long as
// the button is down; a scale resamples by design, so it is not a rest state to measure. Headless
// screenshots repaint the whole frame, so they can't show the Mac compositor's own seams; this
// guard measures the positions those seams come from.
import { execFileSync } from 'node:child_process';
import { existsSync, rmSync } from 'node:fs';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { uuid7 } from '@saver/extension/sync/hlc';
import { TestStack } from '@saver/extension/sync/testing/stack';
import puppeteer, { type Browser, type Page } from 'puppeteer-core';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { pageBlockId, placeId } from '../src/core/page/ids';
import { ORIGIN, hover, moveTo, signIn, startWeb, synced, type WebHarness } from './harness';
import { picture } from './seed';
import { seedJourneys, type JourneyLibrary } from './seed_journeys';

const stack = new TestStack();
let seeded: JourneyLibrary;
/** A page drawn as a sheet of its own colour: a paragraph, then a row of three website cards. */
let sheet = '';
let web: WebHarness | undefined;
let chrome: Browser | undefined;
let chromeProfile: string | undefined;
const pages: Record<'firefox' | 'chrome', Page | undefined> = {
  firefox: undefined,
  chrome: undefined,
};

const WIDTHS = [2001, 1728, 1513, 1512, 1440, 1366, 1280, 1024, 767, 600, 390];
const DPRS = [1, 2];
const MAC_CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const heightFor = (width: number) => (width < 600 ? 844 : 900);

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
  seeded = await seedJourneys(stack, 'web-pixel-grid');
  const { account } = seeded;
  // Website cards with a light page picture and an icon, the user's crop (a hero site card).
  const sites: string[] = [];
  for (const [i, name] of ['Chromatic', 'Feyder', 'Hallway lamps'].entries()) {
    const id = uuid7();
    sites.push(id);
    await account.write('items', id, {
      type: 'bookmark',
      title: name,
      source_url: `https://site${i}.example.com/`,
      source_domain: `site${i}.example.com`,
      source_site_name: name,
      source_description: 'A light page, its words on a pale ground.',
      preview_checked_at: '2026-11-01T09:00:00.000Z',
    });
    await account.attachAsset(
      id,
      uuid7(),
      'preview',
      await picture(1200, 630, 50 + i * 90, 60 + i),
      {
        fields: { width: 1200, height: 630 },
      },
    );
    await account.attachAsset(id, uuid7(), 'icon', await picture(180, 180, 40, 70 + i), {
      fields: { width: 180, height: 180 },
    });
  }
  // "Sheet": a page of its own colour (a sheet, edge to edge on a phone), a paragraph whose line
  // box is not a whole number of pixels, and a row of the three website cards under it.
  sheet = uuid7();
  await account.write('collections', sheet, { name: 'Sheet', sort_key: 'Z', parent_id: null });
  await account.write('page_blocks', pageBlockId(sheet), {
    collection_id: sheet,
    parent_id: null,
    kind: 'page',
    sort_key: null,
    block_props: { doc_color: '#f3eee4' },
  });
  await account.write('page_blocks', uuid7(), {
    collection_id: sheet,
    parent_id: null,
    kind: 'text',
    sort_key: 'F',
    block_props: {
      doc: {
        type: 'paragraph',
        content: [{ type: 'text', text: 'Lamps for the hallway, the ones with a warm light.' }],
      },
    },
  });
  const row = uuid7();
  await account.write('page_blocks', row, {
    collection_id: sheet,
    parent_id: null,
    kind: 'row',
    sort_key: 'V',
    block_props: { title: 'Shortlist', layout: 'row' },
  });
  for (const [i, item] of sites.entries()) {
    await account.addToCollection(item, sheet);
    await account.write('collection_places', placeId(sheet, item), {
      collection_id: sheet,
      item_id: item,
      block_id: row,
      sort_key: String.fromCharCode(70 + i),
    });
  }
  await account.sync();
  await account.upload();
  await account.sync();
  web = await startWeb();
  pages.firefox = await web.open();
  await signIn(pages.firefox, seeded.user);
  // Before the first sync is over, rows still arrive and the grid slides its cards (harness).
  await synced(pages.firefox);
  chromeProfile = await mkdtemp(join(tmpdir(), 'saver-chrome-'));
  chrome = await puppeteer.launch({
    executablePath: chromePath(),
    headless: true,
    userDataDir: chromeProfile,
    args: ['--no-first-run', '--no-default-browser-check'],
  });
  pages.chrome = await chrome.newPage();
  await pages.chrome.goto(`${ORIGIN}/`);
  await signIn(pages.chrome, seeded.user);
  await synced(pages.chrome);
}, 600_000);

afterAll(async () => {
  await chrome?.close().catch(() => undefined);
  if (chromeProfile) rmSync(chromeProfile, { recursive: true, force: true });
  await web?.close();
  if (seeded) await stack.deleteUser(seeded.user.id).catch(() => undefined);
});

interface Route {
  name: string;
  hash: () => string;
  /** The cards drawn at least, at a width (a phone draws fewer of a long row). */
  min: (width: number) => number;
}

const ROUTES: Route[] = [
  { name: 'Home', hash: () => '#/', min: () => 6 },
  { name: 'bookmarks', hash: () => '#/type/bookmarks', min: () => 6 },
  {
    name: 'Flat (rows of 1, 2 and 8, a feature card)',
    hash: () => `#/c/${seeded.parent}`,
    min: (width) => (width < 600 ? 3 : 11),
  },
  { name: 'Sheet (a paragraph over a row)', hash: () => `#/c/${sheet}`, min: () => 3 },
];
const route = (name: string) => ROUTES.find((r) => r.name.startsWith(name))!;

async function goTo(page: Page, hash: string): Promise<void> {
  // A same-document navigation, as the sidebar's links make.
  await page.evaluate((h) => {
    if (location.hash !== h) location.hash = h;
  }, hash);
}

/**
 * Waits until the main pane's cards stop moving: at least `min` drawn, no finite animation or
 * transition running, and the same boxes in two looks 250 ms apart (longer than the grid takes to
 * snap again after its container moves).
 */
async function settle(page: Page, min: number, timeoutMs = 30_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  let last: string | null = null;
  let seen = '';
  while (Date.now() < deadline) {
    const now = await page
      .evaluate((least: number) => {
        const main = document.getElementById('library-main');
        if (!main) return null;
        const frames = [...main.querySelectorAll('.card-frame')];
        if (frames.length < least) return `only ${frames.length}`;
        const moving = document.getAnimations().some((a) => {
          if (a.playState !== 'running') return false;
          const end = a.effect?.getComputedTiming().endTime;
          return typeof end === 'number' && Number.isFinite(end);
        });
        if (moving) return 'moving';
        return frames
          .map((e) => {
            const r = e.getBoundingClientRect();
            return `${r.left},${r.top},${r.width},${r.height}`;
          })
          .join('|');
      }, min)
      .catch(() => null);
    if (now !== null) seen = now.slice(0, 80);
    if (now !== null && now !== 'moving' && !now.startsWith('only ') && now === last) return;
    last = now;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`the cards never settled (at least ${min}); last look: ${seen}`);
}

interface OffGrid {
  item: string | null;
  rect: [number, number, number, number];
  /** The outermost box on the way down from the main pane whose left or top is off the grid. */
  source: string;
}

interface Measure {
  dpr: number;
  count: number;
  /** Turned cards (a tilt, a print), left out. */
  turned: number;
  off: OffGrid[];
  /** The containers whose start is off the grid: the main pane, its content edge, the page. */
  edges: string[];
}

/** Every `.card-frame` in the main pane, and those whose box × DPR is not a whole number. */
function measure(page: Page, only?: string): Promise<Measure> {
  return page.evaluate((onlySelector: string | null) => {
    const dpr = window.devicePixelRatio;
    const main = document.getElementById('library-main')!;
    const offAt = (v: number) => Math.abs(v * dpr - Math.round(v * dpr)) > 0.01;
    const offBox = (r: DOMRect) => [r.left, r.top, r.right, r.bottom].some(offAt);
    const turned = (e: Element) => {
      for (let n: Element | null = e; n && n !== main; n = n.parentElement) {
        const s = getComputedStyle(n);
        if (s.rotate && s.rotate !== 'none' && parseFloat(s.rotate) !== 0) return true;
        if (s.transform && s.transform !== 'none') {
          const m = new DOMMatrixReadOnly(s.transform);
          if (Math.abs(m.b) > 1e-6 || Math.abs(m.c) > 1e-6) return true;
        }
      }
      return false;
    };
    const label = (e: Element) => {
      const r = e.getBoundingClientRect();
      const cls = [...e.classList].slice(0, 3).join('.');
      const s = getComputedStyle(e);
      return `${e.tagName.toLowerCase()}${cls ? `.${cls}` : ''} [${[
        r.left,
        r.top,
        r.width,
        r.height,
      ]
        .map((v) => +v.toFixed(4))
        .join(', ')}] pad ${s.paddingLeft}/${s.paddingTop} margin ${s.marginLeft}/${s.marginTop}`;
    };
    const all = [...main.querySelectorAll<HTMLElement>(onlySelector ?? '.card-frame')].filter(
      (e) => {
        const r = e.getBoundingClientRect();
        return r.width > 0 && r.height > 0;
      },
    );
    const frames = all.filter((e) => !turned(e));
    const off: OffGrid[] = [];
    for (const f of frames) {
      const r = f.getBoundingClientRect();
      if (!offBox(r)) continue;
      const chain: Element[] = [];
      for (let n: Element | null = f; n && n !== main.parentElement; n = n.parentElement)
        chain.unshift(n);
      const first =
        chain.find((n) => {
          const b = n.getBoundingClientRect();
          return offAt(b.left) || offAt(b.top);
        }) ?? f;
      const cell = f.closest('[data-cell], [data-entry]');
      off.push({
        item: cell?.getAttribute('data-cell') || cell?.getAttribute('data-entry') || null,
        rect: [r.left, r.top, r.width, r.height].map((v) => +v.toFixed(4)) as OffGrid['rect'],
        source: label(first),
      });
    }
    const edges: string[] = [];
    const pane = document.querySelector<HTMLElement>('.main-pane');
    const paneBox = pane?.getBoundingClientRect();
    if (pane && paneBox) {
      const s = getComputedStyle(pane);
      const content = paneBox.left + parseFloat(s.borderLeftWidth) + parseFloat(s.paddingLeft);
      if (offAt(paneBox.left)) edges.push(`.main-pane left ${+paneBox.left.toFixed(4)}`);
      if (offAt(content)) edges.push(`.main-pane content edge ${+content.toFixed(4)}`);
    }
    const doc = document.querySelector<HTMLElement>('.page-doc');
    if (doc) {
      const r = doc.getBoundingClientRect();
      if (offAt(r.left)) edges.push(`.page-doc left ${+r.left.toFixed(4)}`);
      if (paneBox && r.right > paneBox.right + 0.01)
        edges.push(`.page-doc overflows the pane by ${+(r.right - paneBox.right).toFixed(4)}`);
    }
    return { dpr, count: frames.length, turned: all.length - frames.length, off, edges };
  }, only ?? null);
}

/** The report of a failed check: how many cards are off, and where the first ones come from. */
const report = (m: Measure) =>
  m.off
    .slice(0, 4)
    .map((o) => `${o.item} at [${o.rect.join(', ')}] from ${o.source}`)
    .join('\n');

/** Checks one route at the page's current viewport. */
async function check(page: Page, r: Route, width: number, what: string): Promise<void> {
  await goTo(page, r.hash());
  await settle(page, r.min(width));
  const m = await measure(page);
  expect(m.count, `${r.name}: cards drawn`).toBeGreaterThanOrEqual(r.min(width));
  expect(m.edges, `${r.name}, ${what}: containers off the grid`).toEqual([]);
  expect(
    m.off.length,
    `${r.name}, ${what}: ${m.off.length} of ${m.count} cards off the grid (${m.turned} turned, left out)\n${report(m)}`,
  ).toBe(0);
}

describe.each(['firefox', 'chrome'] as const)('%s', (browser) => {
  describe.each(DPRS)('DPR %i', (dpr) => {
    describe.each(ROUTES.map((r) => r.name))('%s', (name) => {
      test.each(WIDTHS)(
        'at %i px every card sits on whole device pixels',
        async (width) => {
          const page = pages[browser]!;
          await page.setViewport({ width, height: heightFor(width), deviceScaleFactor: dpr });
          const ratio = await page.evaluate(() => window.devicePixelRatio);
          expect(ratio, 'the viewport has the DPR asked for').toBe(dpr);
          await check(page, route(name), width, `${browser} DPR ${dpr} at ${width} px`);
        },
        120_000,
      );
    });

    test.each([1440, 1513])(
      'at %i px a hovered card, lifted, still sits on whole device pixels',
      async (width) => {
        const page = pages[browser]!;
        await page.setViewport({ width, height: heightFor(width), deviceScaleFactor: dpr });
        for (const r of [route('bookmarks'), route('Flat'), route('Sheet')]) {
          await goTo(page, r.hash());
          await settle(page, r.min(width));
          // The pointer onto a card in steps, as a person moves it; the card lifts under it.
          await hover(page, { selector: '#library-main .card-host', avoid: '.card-bar' });
          await settle(page, r.min(width));
          const lifted = await page.evaluate(() => {
            const frame = document.querySelector('#library-main .card-host:hover .card-frame');
            return frame ? getComputedStyle(frame).transform : null;
          });
          expect(lifted, `${r.name}: a card is hovered and lifted`).toMatch(/^matrix\(/);
          const m = await measure(page, '.card-host:hover .card-frame');
          expect(m.count, `${r.name}: the hovered card`).toBe(1);
          expect(
            m.off.length,
            `${r.name}, ${browser} DPR ${dpr} at ${width} px, hovered:\n${report(m)}`,
          ).toBe(0);
          // Away from the cards again (the sidebar's edge).
          await moveTo(page, 4, heightFor(width) - 4);
        }
      },
      120_000,
    );
  });

  test('after a real wheel scroll, the cards drawn below sit on whole pixels too', async () => {
    const page = pages[browser]!;
    for (const dpr of DPRS) {
      await page.setViewport({ width: 1440, height: 900, deviceScaleFactor: dpr });
      await goTo(page, route('Flat').hash());
      await settle(page, 11);
      // The pointer over the page, then the wheel, as a person scrolls.
      await moveTo(page, 900, 500);
      for (let i = 0; i < 4; i++) await page.mouse.wheel({ deltaY: 333 });
      await settle(page, 6);
      const scrolled = await page.evaluate(
        () => document.querySelector('.main-scroll')?.scrollTop ?? 0,
      );
      expect(scrolled, 'the page scrolled').toBeGreaterThan(300);
      const m = await measure(page);
      expect(
        m.off.length,
        `${browser} DPR ${dpr}, scrolled ${scrolled}: ${m.off.length} of ${m.count} cards off the grid\n${report(m)}`,
      ).toBe(0);
      // And back to the top with the wheel.
      for (let i = 0; i < 8; i++) await page.mouse.wheel({ deltaY: -333 });
      await settle(page, 6);
    }
  }, 180_000);
});

test('in dark, Chrome at DPR 2 (the user setup), every card sits on whole device pixels', async () => {
  const page = pages.chrome!;
  await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: 'dark' }]);
  try {
    for (const width of [1512, 1513]) {
      await page.setViewport({ width, height: 900, deviceScaleFactor: 2 });
      for (const r of ROUTES) await check(page, r, width, `chrome dark DPR 2 at ${width} px`);
    }
  } finally {
    await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: 'light' }]);
  }
}, 180_000);
