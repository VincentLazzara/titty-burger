// e2e:web_touch_targets (AU-10, round 2, 2026-11-29): on a phone every control is at least 24 × 24
// px (WCAG 2.5.8 Target Size, Minimum). The audit measured "Insert a block here" 15 × 15 and the
// "In UI Inspo" chips 55 × 20 at 390 px. This walks the main routes at 390 px in Firefox set up as
// a touch screen (a coarse pointer that cannot hover, so the controls a phone shows are shown) and
// measures every visible button, link, tab, chip and field, scrolling the whole main pane; then a
// block in use (tapped), and the sidebar's drawer. Any control under 24 px in either direction
// fails, named with its route, label and class. A control hidden until hover still takes a tap on
// a phone, so it counts too. Excluded: what takes no tap (pointer-events: none, inert, aria-hidden,
// visually hidden text for screen readers).
// Its review (2026-11-29) found what the first walk could not see: a to-do's box (18 × 18), the
// size sliders' thumbs (14 × 14, on 7 of 10 of the user's collection pages; the audit's "Library
// 14 × 14"), and an open item's chips ("×" 20 × 20, a collection's name and the source link
// 18 px high). The walk now measures sliders and splitters too, has to-dos, and opens an item by
// a real tap. A control may keep its look and take taps around it (a hit area drawn by a
// pseudo-element, as Switch does): what counts is where a tap lands, so a small box passes when a
// tap 11.5 px from its centre, each way, still lands on it.
import { uuid7 } from '@saver/extension/sync/hlc';
import { TestStack } from '@saver/extension/sync/testing/stack';
import type { Page } from 'puppeteer-core';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { pageBlockId, placeId } from '../src/core/page/ids';
import { ORIGIN, signIn, startWeb, waitFor, type WebHarness } from './harness';
import { seedLibrary, seedLots, type Seeded } from './seed';

const stack = new TestStack();
let seeded: Seeded;
let web: WebHarness | undefined;
let page: Page;
const ids: Record<string, string> = {};
const MIN = 24;

const doc = (text: string) => ({ type: 'paragraph', content: [{ type: 'text', text }] });

beforeAll(async () => {
  seeded = await seedLibrary(stack, 'web-touch-targets');
  const { account } = seeded;
  Object.assign(ids, seeded.ids, await seedLots(account));
  // A parent with two children (its page reads them down, each child's page links back up), a
  // row with a subtitle, text lines and two tabs.
  ids.flat = uuid7();
  ids.bath = uuid7();
  ids.office = uuid7();
  await account.write('collections', ids.flat, { name: 'Flat', sort_key: 'B', parent_id: null });
  await account.write('collections', ids.bath, {
    name: 'Bathroom',
    sort_key: 'B',
    parent_id: ids.flat,
  });
  await account.write('collections', ids.office, {
    name: 'Office',
    sort_key: 'C',
    parent_id: ids.flat,
  });
  for (const ref of ['lamp', 'plant', 'product']) await account.addToCollection(ids[ref], ids.flat);
  await account.addToCollection(ids.rug, ids.bath);
  await account.addToCollection(ids.chair, ids.office);
  await account.addToCollection(ids.jacks, ids.office);
  // Read later shows the article's home: a chip on its card.
  await account.addToCollection(ids.article, ids.office);
  ids.row = uuid7();
  ids.tab = uuid7();
  const blocks: [string, Record<string, unknown>][] = [
    [pageBlockId(ids.flat), { parent_id: null, kind: 'page', sort_key: null, block_props: {} }],
    [ids.tab, { parent_id: null, kind: 'tab', sort_key: 'V', block_props: { name: 'Plan' } }],
    [uuid7(), { parent_id: null, kind: 'tab', sort_key: 'l', block_props: { name: 'Ideas' } }],
    [
      uuid7(),
      {
        parent_id: ids.tab,
        kind: 'text',
        sort_key: 'a',
        block_props: { style: 'heading', doc: doc('Living room') },
      },
    ],
    [
      uuid7(),
      {
        parent_id: ids.tab,
        kind: 'text',
        sort_key: 'b',
        block_props: { doc: doc('Paint first.') },
      },
    ],
    [
      uuid7(),
      {
        parent_id: ids.tab,
        kind: 'text',
        sort_key: 'bb',
        block_props: { style: 'todo', checked: false, doc: doc('Buy brushes') },
      },
    ],
    [
      uuid7(),
      {
        parent_id: ids.tab,
        kind: 'text',
        sort_key: 'bc',
        block_props: { style: 'todo', checked: true, doc: doc('Tape the edges') },
      },
    ],
    [
      ids.row,
      {
        parent_id: ids.tab,
        kind: 'row',
        sort_key: 'c',
        block_props: { title: 'Lights', subtitle: 'Warm, low', layout: 'grid' },
      },
    ],
  ];
  for (const [id, fields] of blocks)
    await account.write('page_blocks', id, { collection_id: ids.flat, ...fields });
  for (const [i, ref] of ['lamp', 'plant'].entries())
    await account.write('collection_places', placeId(ids.flat, ids[ref]), {
      collection_id: ids.flat,
      item_id: ids[ref],
      block_id: ids.row,
      sort_key: 'ab'[i],
    });
  await account.sync();
  await account.upload();
  await account.sync();
  // A phone: a coarse pointer that cannot hover (Firefox's pointer capability prefs: 1 = coarse).
  web = await startWeb({
    prefs: { 'ui.primaryPointerCapabilities': 1, 'ui.allPointerCapabilities': 1 },
  });
  page = await web.open('#/');
  await page.setViewport({ width: 1280, height: 1000 });
  await signIn(page, seeded.user);
  await waitFor(
    page,
    () => /Synced/i.test(document.querySelector('nav')?.textContent ?? ''),
    undefined,
    60_000,
  );
  await page.setViewport({ width: 390, height: 844 });
});

afterAll(async () => {
  await web?.close();
  if (seeded) await stack.deleteUser(seeded.user.id).catch(() => undefined);
});

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Controls the walk must meet, so a check that measured nothing cannot pass (route: names). */
const seen = new Map<string, Set<string>>();
const WATCHED: [string, string][] = [
  ['home-tag', '.home-tag'],
  ['page-parent', '.page-parent'],
  ['page-down-title', '.page-down-title'],
  ['page-row-subtitle', '.page-row-subtitle'],
  ['page-tab', '.page-tab'],
  ['sb-tree-chevron', '.sb-tree-chevron'],
  ['todo', '.page-todo-box'],
  ['slider', '[role="slider"]'],
  ['chip-remove', '[data-chip] button'],
  ['chip-link', '[data-chip] a'],
  ['source', '[data-overlay-meta] a'],
];

/**
 * The controls under `root` (a selector) on screen now that are smaller than MIN in either
 * direction, as "label w×h <tag.class>"; also the WATCHED classes among the controls measured.
 */
async function smallNow(root: string, route: string) {
  const { small, met } = await page.evaluate(
    (rootSel, min, watched) => {
      const sel = [
        'button',
        'a[href]',
        'input:not([type="hidden"])',
        'select',
        'textarea',
        'summary',
        '[role="button"]',
        '[role="link"]',
        '[role="tab"]',
        '[role="checkbox"]',
        '[role="switch"]',
        '[role="radio"]',
        '[role="menuitem"]',
        '[role="option"]',
        '[role="slider"]',
        '[role="separator"][tabindex]',
        '[role="combobox"]',
        '[role="treeitem"]',
      ].join(',');
      const scope = document.querySelector(rootSel) ?? document.body;
      const out: string[] = [];
      const met: string[] = [];
      // Where a tap lands: the control itself (or what is inside it), its hit area included.
      const lands = (el: HTMLElement, x: number, y: number) => {
        const hit = document.elementFromPoint(x, y);
        return hit !== null && (hit === el || el.contains(hit));
      };
      const reach = min / 2 - 0.5;
      for (const el of scope.querySelectorAll<HTMLElement>(sel)) {
        const r = el.getBoundingClientRect();
        if (r.width === 0 || r.height === 0) continue;
        if (r.bottom <= 0 || r.top >= innerHeight || r.right <= 0 || r.left >= innerWidth) continue;
        const cs = getComputedStyle(el);
        if (cs.visibility === 'hidden' || cs.pointerEvents === 'none' || cs.display === 'none')
          continue;
        if (el.closest('[aria-hidden="true"], [inert], .sr-only')) continue;
        // Visually hidden for screen readers (clipped to a pixel): it takes no tap.
        if (r.width <= 1 && r.height <= 1) continue;
        const measured = () => {
          for (const [name, s] of watched) if (el.matches(s)) met.push(name);
        };
        if (r.width >= min && r.height >= min) {
          measured();
          continue;
        }
        // A small box: a tap 11.5 px from its centre, each way, must land on it. Measured only
        // where the control is on top and the probes are where it can be tapped now: on screen
        // and inside every pane that scrolls it (a sticky bar over it, or the main pane's edge
        // under the phone's top bar, is not its size; the walk meets it again further down). The
        // prod copy found a slider thumb 3 px under that edge, its hit area cut by the pane.
        const cx = r.left + r.width / 2;
        const cy = r.top + r.height / 2;
        let [left, top, right, bottom] = [0, 0, innerWidth, innerHeight];
        for (let p = el.parentElement; p; p = p.parentElement) {
          const o = getComputedStyle(p);
          // A box that clips; `display: contents` (the overlay's columns on a phone) makes none.
          if (o.display === 'contents' || !/auto|scroll/.test(o.overflowX + o.overflowY)) continue;
          const q = p.getBoundingClientRect();
          [left, top] = [Math.max(left, q.left), Math.max(top, q.top)];
          [right, bottom] = [Math.min(right, q.right), Math.min(bottom, q.bottom)];
        }
        const onScreen =
          cx - reach >= left && cx + reach < right && cy - reach >= top && cy + reach < bottom;
        if (!onScreen || !lands(el, cx, cy)) continue;
        measured();
        const probes: [number, number][] = [
          [cx - reach, cy],
          [cx + reach, cy],
          [cx, cy - reach],
          [cx, cy + reach],
        ];
        if (probes.every(([x, y]) => lands(el, x, y))) continue;
        const label = (el.getAttribute('aria-label') || el.textContent || '').trim().slice(0, 32);
        const cls = typeof el.className === 'string' ? el.className.split(/\s+/)[0] : '';
        out.push(
          `${label} ${Math.round(r.width)}×${Math.round(r.height)} <${el.tagName.toLowerCase()}.${cls}>`,
        );
      }
      return { small: out, met };
    },
    root,
    MIN,
    WATCHED,
  );
  const at = seen.get(route) ?? new Set<string>();
  for (const c of met) at.add(c);
  seen.set(route, at);
  return small;
}

/** Scrolls the main pane from the top to its end, collecting the small controls on the way. */
async function walk(route: string): Promise<string[]> {
  await page.goto(`${ORIGIN}/${route}`);
  await waitFor(page, () => document.querySelector('.main-scroll') !== null, undefined, 30_000);
  await pause(1500);
  const found = new Set<string>();
  for (let i = 0; i < 60; i++) {
    for (const s of await smallNow('body', route)) found.add(s);
    const end = await page.evaluate(() => {
      const s = document.querySelector<HTMLElement>('.main-scroll')!;
      if (s.scrollTop + s.clientHeight >= s.scrollHeight - 2) return true;
      s.scrollTop += Math.round(s.clientHeight * 0.7);
      return false;
    });
    if (end) break;
    await pause(300);
  }
  return [...found].map((s) => `${route}: ${s}`);
}

test('the phone is a touch screen here: no hover, a coarse pointer', async () => {
  expect(
    await page.evaluate(() => ({
      hover: matchMedia('(hover: none)').matches,
      coarse: matchMedia('(pointer: coarse)').matches,
      width: innerWidth,
    })),
  ).toEqual({ hover: true, coarse: true, width: 390 });
});

test('every control on the main routes is at least 24 × 24 px', async () => {
  const routes = [
    '#/',
    '#/auctions',
    '#/later',
    '#/collections',
    '#/type/images',
    // A page with tabs, a row and text; a child (its path above the title); a parent without
    // tabs (its children read down under headings); a plain one.
    `#/c/${ids.flat}`,
    `#/c/${ids.office}`,
    `#/c/${ids.home}`,
    `#/c/${ids.trip}`,
  ];
  const small: string[] = [];
  for (const route of routes) small.push(...(await walk(route)));
  expect(small).toEqual([]);
  // It met the controls that were small: the chips, the path, a read-down heading, a subtitle.
  const met = (route: string) => [...(seen.get(route) ?? [])];
  expect(met('#/later')).toContain('home-tag');
  expect(met('#/type/images')).toContain('home-tag');
  expect(met(`#/c/${ids.office}`)).toContain('page-parent');
  expect(met(`#/c/${ids.home}`)).toContain('page-down-title');
  expect(met(`#/c/${ids.flat}`)).toEqual(
    expect.arrayContaining(['page-row-subtitle', 'page-tab', 'todo']),
  );
  // A size slider's thumb, on a page that shows one (the audit's "Library 14 × 14").
  const pages = [ids.flat, ids.office, ids.home, ids.trip].flatMap((id) => met(`#/c/${id}`));
  expect(pages).toContain('slider');
});

test('an open item, opened by a tap: its chips, links and buttons are at least 24 × 24 px', async () => {
  await page.goto(`${ORIGIN}/#/c/${ids.flat}`);
  await waitFor(
    page,
    (id) => document.querySelector(`[data-cell="${id}"]`) !== null,
    ids.lamp,
    30_000,
  );
  await pause(1200);
  const card = await page.evaluate((id) => {
    const el = document.querySelector<HTMLElement>(`[data-cell="${id}"]`)!;
    el.scrollIntoView({ block: 'center' });
    const r = el.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  }, ids.lamp);
  await pause(300);
  await page.touchscreen.tap(card.x, card.y);
  await waitFor(
    page,
    () => document.querySelector('[role="dialog"] [data-chip="collection"]') !== null,
    undefined,
    20_000,
  );
  await pause(800);
  const found = new Set<string>();
  for (let i = 0; i < 20; i++) {
    for (const s of await smallNow('[role="dialog"]', 'item')) found.add(s);
    const end = await page.evaluate(() => {
      const s = [...document.querySelectorAll<HTMLElement>('[role="dialog"] *')].find(
        (e) => e.scrollHeight > e.clientHeight + 2 && getComputedStyle(e).overflowY !== 'visible',
      );
      if (!s || s.scrollTop + s.clientHeight >= s.scrollHeight - 2) return true;
      s.scrollTop += Math.round(s.clientHeight * 0.7);
      return false;
    });
    if (end) break;
    await pause(250);
  }
  expect([...found]).toEqual([]);
  expect([...(seen.get('item') ?? [])]).toEqual(
    expect.arrayContaining(['chip-remove', 'chip-link', 'source']),
  );
  await page.keyboard.press('Escape');
});

test('a block in use shows a handle and a menu of at least 24 × 24 px', async () => {
  await page.goto(`${ORIGIN}/#/c/${ids.flat}`);
  await waitFor(
    page,
    () => document.querySelector('.page-block[data-kind="text"]') !== null,
    undefined,
    30_000,
  );
  await pause(800);
  // A real tap on the text line (the page's pointer, not a focus() call).
  const at = await page.evaluate(() => {
    const b = document.querySelector<HTMLElement>('.page-block[data-kind="text"]')!;
    b.scrollIntoView({ block: 'center' });
    const r = b.getBoundingClientRect();
    return { x: r.left + Math.min(60, r.width / 2), y: r.top + r.height / 2 };
  });
  await page.mouse.click(at.x, at.y);
  await waitFor(
    page,
    () => document.querySelector('.page-block[data-focused]') !== null,
    undefined,
  );
  await pause(400);
  const shown = await page.evaluate(() =>
    [
      ...document.querySelectorAll<HTMLElement>(
        '.page-block[data-focused] :is(.page-handle, .page-block-more)',
      ),
    ].map(
      (e) => getComputedStyle(e).pointerEvents !== 'none' && e.getBoundingClientRect().width > 0,
    ),
  );
  expect(shown).toEqual([true, true]);
  expect(await smallNow('.page-block[data-focused]', 'block in use')).toEqual([]);
  // The "+" between blocks shows under a pointer that hovers; here it never shows, so while
  // hidden it takes no tap (the block's menu inserts above and below).
  const plus = await page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>('.page-gap:not([data-open]) .page-gap-plus')].map(
      (e) => getComputedStyle(e).pointerEvents,
    ),
  );
  expect(plus.length).toBeGreaterThan(1);
  expect(new Set(plus)).toEqual(new Set(['none']));

  // So the block's menu is the way to insert next to it, and it must open on the screen: its
  // "Insert below" list opened cut off at the left at 390 px (review of round 2). Real taps.
  const centre = (sel: string) =>
    page.evaluate((s) => {
      const el = [...document.querySelectorAll<HTMLElement>(s)].find(
        (e) => e.getBoundingClientRect().width > 0,
      );
      if (!el) return null;
      const r = el.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    }, sel);
  const more = (await centre('.page-block[data-focused] .page-block-more'))!;
  await page.touchscreen.tap(more.x, more.y);
  await waitFor(page, () => document.querySelector('[role="menu"]') !== null, undefined);
  await pause(400);
  const below = await page.evaluate(() => {
    const item = [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
      (e) => e.textContent?.trim() === 'Insert below',
    )!;
    const r = item.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  });
  await page.touchscreen.tap(below.x, below.y);
  await waitFor(page, () => document.querySelectorAll('[role="menu"]').length === 2, undefined);
  await pause(500);
  const sub = await page.evaluate(() => {
    const r = [
      ...document.querySelectorAll<HTMLElement>('[role="menu"]'),
    ][1].getBoundingClientRect();
    return { left: r.left, right: r.right, width: innerWidth };
  });
  expect(sub.left).toBeGreaterThanOrEqual(0);
  expect(sub.right).toBeLessThanOrEqual(sub.width);
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
});

test('the sidebar’s drawer: every row, chevron and button is at least 24 × 24 px', async () => {
  await page.goto(`${ORIGIN}/#/`);
  await waitFor(
    page,
    () => document.querySelector('button[aria-label="Show the sidebar"]') !== null,
    undefined,
    30_000,
  );
  const open = await page.evaluate(() => {
    const r = document
      .querySelector('button[aria-label="Show the sidebar"]')!
      .getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  });
  await page.mouse.click(open.x, open.y);
  await waitFor(page, () => document.querySelector('[role="dialog"] nav') !== null, undefined);
  await pause(600);
  const found = new Set<string>();
  for (let i = 0; i < 20; i++) {
    for (const s of await smallNow('[role="dialog"]', 'drawer')) found.add(s);
    const end = await page.evaluate(() => {
      const s = [...document.querySelectorAll<HTMLElement>('[role="dialog"] *')].find(
        (e) => e.scrollHeight > e.clientHeight + 2 && getComputedStyle(e).overflowY !== 'visible',
      );
      if (!s || s.scrollTop + s.clientHeight >= s.scrollHeight - 2) return true;
      s.scrollTop += Math.round(s.clientHeight * 0.7);
      return false;
    });
    if (end) break;
    await pause(250);
  }
  expect([...found]).toEqual([]);
  expect([...(seen.get('drawer') ?? [])]).toContain('sb-tree-chevron');
});
