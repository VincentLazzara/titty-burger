// e2e:web_collection_icons (2026-11-21, mockups A, C and D; the user: "lets think of ways to make
// sidebar icons for projects more visual clear. Nested ones (bathroom, walldecor) should be shown
// if theyre not expanded … maybe we add in custom icons, svgs, etc." and "Icon picker is good.
// Incorporate ~/Desktop/color to easily select nice color combo;s"). A glyph
// and a Wada pair picked from a row's tile show on that row and on the rail's tile, reach the
// server as the page block's `icon`, and survive a reload; a closed parent shows its children as
// tiny tiles; the rail has top-level tiles only, and a parent's flyout opens on hover and on focus
// with ArrowRight, lists its children, and Escape gives the focus back to the tile; at 390 px the
// sidebar drawer and the picker scroll no page sideways.
import { TestStack } from '@saver/extension/sync/testing/stack';
import type { Page } from 'puppeteer-core';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { click, poll, signIn, startWeb, waitFor, type WebHarness } from './harness';
import { seedTree } from './nested';
import { seedLibrary, type Seeded } from './seed';

const stack = new TestStack();
let seeded: Seeded;
let web: WebHarness | undefined;
let page: Page;
let ids: Record<string, string>;

beforeAll(async () => {
  seeded = await seedLibrary(stack, 'web-collection-icons');
  ids = await seedTree(seeded);
  web = await startWeb();
  page = await web.open('#/');
  await page.setViewport({ width: 1280, height: 900 });
  await signIn(page, seeded.user);
  await waitFor(page, () => document.querySelector('[data-depth="2"]') !== null, undefined, 30_000);
});

afterAll(async () => {
  await web?.close();
  if (seeded) await stack.deleteUser(seeded.user.id).catch(() => undefined);
});

const row = (id: string) =>
  `[data-place="collection"]:has(> a[href="#/c/${encodeURIComponent(id)}"])`;
const railTile = (name: string) => `nav a.sb-rail-coll[aria-label="${name}"]`;

/** A tile's look: its kind, its glyph's Lucide class, and its colours. */
const tileOf = (selector: string) =>
  page.evaluate((sel) => {
    const tile = document.querySelector<HTMLElement>(`${sel} .ci-tile`);
    if (!tile) return null;
    return {
      kind: tile.getAttribute('data-kind'),
      glyph: [...(tile.querySelector('svg')?.classList ?? [])].find(
        (c) => c.startsWith('lucide-') && c !== 'lucide-icon',
      ),
      fg: tile.style.getPropertyValue('--ci-fg'),
      bg: tile.style.getPropertyValue('--ci-bg'),
    };
  }, selector);

const flyoutItems = () =>
  page.evaluate(() =>
    [...document.querySelectorAll('[data-rail-flyout] [role="menuitem"]')].map(
      (el) => el.querySelector('.sb-fly-name')?.textContent ?? '',
    ),
  );

const fold = async () => {
  await click(page, 'Fold the sidebar');
  await waitFor(page, () => document.querySelector('a.sb-rail-coll') !== null, undefined);
};
const unfold = async () => {
  await click(page, 'Unfold the sidebar');
  await waitFor(page, () => document.querySelector('[data-depth]') !== null, undefined);
};

let picked: { fg: string; bg: string } = { fg: '', bg: '' };

test('a glyph and a Wada pair picked from the tile show on the row and the rail, and stay', async () => {
  await page.click(`${row(ids.office)} .sb-mark`);
  await waitFor(
    page,
    () =>
      [...document.querySelectorAll('[role="dialog"]')].some((d) =>
        d.textContent?.includes('Icon for Office'),
      ),
    undefined,
  );
  // The tile opens the picker; it does not follow the link.
  expect(await page.evaluate(() => location.hash)).toBe('#/');
  await page.type('[role="dialog"] input[data-icon-search]', 'gem');
  await page.click('[role="dialog"] [data-all-glyphs] [data-glyph="gem"]');
  await waitFor(page, () => document.querySelector('[data-combos] button') !== null, undefined);
  picked = await page.evaluate(() => {
    const b = document.querySelector<HTMLElement>('[data-combos] button')!;
    b.click();
    return { fg: b.getAttribute('data-fg')!, bg: b.getAttribute('data-bg')! };
  });
  await page.keyboard.press('Escape');
  await waitFor(page, () => document.querySelector('[role="dialog"]') === null, undefined);
  // Focus is back on the row's link.
  expect(
    await page.evaluate(
      (id) => document.activeElement?.getAttribute('href') === `#/c/${encodeURIComponent(id)}`,
      ids.office,
    ),
  ).toBe(true);
  await poll(
    () => tileOf(row(ids.office)),
    (t) => t?.glyph === 'lucide-gem' && t.fg === picked.fg && t.bg === picked.bg,
  );
  // The server has it on the collection's page block.
  await poll(
    async () => {
      const rows = (await stack.request(
        'GET',
        `/rest/v1/page_blocks?collection_id=eq.${ids.office}&kind=eq.page&select=block_props`,
        { key: stack.serviceKey, token: stack.serviceKey },
      )) as { block_props: { icon?: unknown } }[];
      return (rows[0]?.block_props?.icon ?? null) as Record<string, unknown> | null;
    },
    (icon) =>
      icon?.kind === 'glyph' &&
      icon.name === 'gem' &&
      icon.fg === picked.fg &&
      icon.bg === picked.bg,
    30_000,
  );
  await fold();
  expect(await tileOf(railTile('Office'))).toMatchObject({ glyph: 'lucide-gem', ...picked });
  await page.reload();
  await waitFor(page, () => document.querySelector('a.sb-rail-coll') !== null, undefined, 30_000);
  await poll(
    () => tileOf(railTile('Office')),
    (t) => t?.glyph === 'lucide-gem' && t.fg === picked.fg && t.bg === picked.bg,
  );
  await unfold();
  expect(await tileOf(row(ids.office))).toMatchObject({ glyph: 'lucide-gem', ...picked });
});

test('a closed parent shows its children as tiny tiles after its name', async () => {
  await click(page, 'Hide Apartment’s subcollections');
  await waitFor(page, (sel) => document.querySelector(`${sel} [data-kids]`) !== null, row(ids.apt));
  const closed = await page.evaluate((sel) => {
    const a = document.querySelector(`${sel} > a`)!;
    return {
      name: a.querySelector('.truncate')?.textContent,
      minis: a.querySelectorAll('[data-kids] .ci-tile[data-variant="mini"]').length,
      spoken: a.querySelector('.sr-only')?.textContent,
      kidsText: a.querySelector('[data-kids]')?.textContent,
    };
  }, row(ids.apt));
  expect(closed).toEqual({
    name: 'Apartment',
    minis: 2,
    spoken: ', 2 subcollections',
    kidsText: '',
  });
  await click(page, 'Show Apartment’s subcollections');
  await waitFor(page, () => document.querySelector('[data-depth="2"]') !== null, undefined);
  // Open again, a child row has its bare glyph on the parent's guide line.
  const child = await page.evaluate((sel) => {
    const a = document.querySelector<HTMLElement>(`${sel} > a`)!;
    return {
      variant: a.querySelector('.ci-tile')?.getAttribute('data-variant'),
      guides: a.style.getPropertyValue('--sb-guides').includes('linear-gradient'),
    };
  }, row(ids.bed));
  expect(child).toEqual({ variant: 'glyph', guides: true });
});

test('the rail shows top-level tiles; a parent’s flyout opens on hover and on ArrowRight', async () => {
  await fold();
  const tiles = await page.evaluate(() =>
    [...document.querySelectorAll('nav a.sb-rail-coll')].map((a) => a.getAttribute('aria-label')),
  );
  expect(tiles).toEqual(expect.arrayContaining(['Apartment', 'Office']));
  for (const child of ['Bathroom', 'Sink', 'Bedroom']) expect(tiles).not.toContain(child);
  expect(
    await page.evaluate(
      (sel) => document.querySelector(`${sel} .sb-rail-kids`)?.textContent,
      railTile('Apartment'),
    ),
  ).toBe('2');

  // Hover.
  await page.hover(railTile('Apartment'));
  await waitFor(page, () => document.querySelector('[data-rail-flyout]') !== null, undefined);
  expect(await flyoutItems()).toEqual([
    'Apartment',
    'Bathroom',
    'Sink',
    'Bedroom',
    'New subcollection',
  ]);
  await page.mouse.move(900, 700);
  await waitFor(page, () => document.querySelector('[data-rail-flyout]') === null, undefined);

  // Keyboard: focus, ArrowRight, the arrows, Escape.
  await page.focus(railTile('Apartment'));
  await page.keyboard.press('ArrowRight');
  await waitFor(page, () => !!document.activeElement?.closest('[data-rail-flyout]'), undefined);
  await page.keyboard.press('ArrowDown');
  expect(
    await page.evaluate(() => document.activeElement?.querySelector('.sb-fly-name')?.textContent),
  ).toBe('Bathroom');
  await page.keyboard.press('Escape');
  await waitFor(page, () => document.querySelector('[data-rail-flyout]') === null, undefined);
  expect(await page.evaluate(() => document.activeElement?.getAttribute('aria-label'))).toBe(
    'Apartment',
  );

  // A child's row opens its page, and the menu closes.
  await page.focus(railTile('Apartment'));
  await page.keyboard.press('ArrowRight');
  await waitFor(page, () => document.querySelector('[data-rail-flyout]') !== null, undefined);
  await page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>('[data-rail-flyout] [role="menuitem"]')]
      .find((el) => el.textContent?.includes('Bedroom'))!
      .click(),
  );
  await poll(
    () => page.evaluate(() => location.hash),
    (h) => h === `#/c/${ids.bed}`,
  );
  await waitFor(page, () => document.querySelector('[data-rail-flyout]') === null, undefined);
  await page.evaluate(() => (location.hash = '#/'));
  await unfold();
});

test('at 390 px the drawer and the picker scroll nothing sideways', async () => {
  await page.setViewport({ width: 390, height: 844 });
  await page.reload();
  await waitFor(
    page,
    () => document.querySelector('button[aria-label="Show the sidebar"]') !== null,
    undefined,
    30_000,
  );
  const fits = () => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth);
  expect(await fits()).toBe(true);
  await click(page, 'Show the sidebar');
  // The desktop sidebar stays in the page, hidden, at this width: the drawer has its own rows.
  const mark = `.sb-drawer ${row(ids.office)} .sb-mark`;
  await waitFor(page, (sel) => document.querySelector(sel) !== null, mark);
  expect(await fits()).toBe(true);
  await page.click(mark);
  await waitFor(page, () => document.querySelector('[data-icon-picker]') !== null, undefined);
  const box = await page.evaluate(() => {
    const r = document
      .querySelector('[data-icon-picker]')!
      .closest('[role="dialog"]')!
      .getBoundingClientRect();
    return { left: r.left, right: r.right };
  });
  expect(box.left).toBeGreaterThanOrEqual(0);
  expect(box.right).toBeLessThanOrEqual(390);
  expect(await fits()).toBe(true);
  await page.keyboard.press('Escape');
  await page.setViewport({ width: 1280, height: 900 });
});
