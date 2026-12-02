// e2e:web_nested_sidebar (WP-10.32, ADR-0018 §2, §6): the sidebar draws the tree; dragging
// Office into Sink nests it a level below, Undo puts it back; a chevron folds Bathroom and the
// fold survives a reload; dropping a collection on the "Collections" head un-nests it; the
// breadcrumbs on Sink's page open each level. Drags are the browser's native events with one
// DataTransfer, as a person's drag fires them.
import { TestStack } from '@saver/extension/sync/testing/stack';
import type { Page } from 'puppeteer-core';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { click, poll, signIn, startWeb, waitFor, type WebHarness } from './harness';
import { seedTree, sidebarRows } from './nested';
import { seedLibrary, type Seeded } from './seed';

const stack = new TestStack();
let seeded: Seeded;
let web: WebHarness | undefined;
let page: Page;
let ids: Record<string, string>;

beforeAll(async () => {
  seeded = await seedLibrary(stack, 'web-nested-sidebar');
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

const row = (name: string) =>
  `[data-place="collection"]:has(> a[href="#/c/${encodeURIComponent(name)}"])`;

/** Drags the collection row `from` onto `onto` (a selector) at `dy` of its height, and drops. */
async function drag(fromId: string, onto: string, dy = 0.5) {
  await page.evaluate(
    (src, dst, y) => {
      const a = document.querySelector<HTMLElement>(`a[href="#/c/${encodeURIComponent(src)}"]`)!;
      const target = document.querySelector<HTMLElement>(dst)!;
      const r = target.getBoundingClientRect();
      const at = { clientX: r.left + r.width / 2, clientY: r.top + r.height * y, bubbles: true };
      const dt = new DataTransfer();
      a.dispatchEvent(new DragEvent('dragstart', { ...at, dataTransfer: dt }));
      target.dispatchEvent(
        new DragEvent('dragenter', { ...at, dataTransfer: dt, cancelable: true }),
      );
      target.dispatchEvent(
        new DragEvent('dragover', { ...at, dataTransfer: dt, cancelable: true }),
      );
      target.dispatchEvent(new DragEvent('drop', { ...at, dataTransfer: dt, cancelable: true }));
      a.dispatchEvent(new DragEvent('dragend', { ...at, dataTransfer: dt }));
    },
    fromId,
    onto,
    dy,
  );
}

const depthOf = async (name: string) =>
  (await sidebarRows(page)).find((r) => r[0] === name)?.[1] ?? null;

test('draws the tree indented by depth', async () => {
  const rows = await sidebarRows(page);
  const names = rows.map((r) => r[0]);
  expect(names.indexOf('Bathroom')).toBe(names.indexOf('Apartment') + 1);
  expect(rows.find((r) => r[0] === 'Sink')?.[1]).toBe(2);
  expect(rows.find((r) => r[0] === 'Bedroom')?.[1]).toBe(1);
});

test('drags Office into Sink, and Undo puts it back', async () => {
  await drag(ids.office, row(ids.sink));
  await poll(
    () => depthOf('Office'),
    (d) => d === 3,
  );
  await click(page, 'Undo');
  await poll(
    () => depthOf('Office'),
    (d) => d === 0,
  );
});

test('folds Bathroom by its chevron, and the fold survives a reload', async () => {
  await click(page, 'Hide Bathroom’s subcollections');
  await poll(
    async () => (await sidebarRows(page)).map((r) => r[0]),
    (n) => !n.includes('Sink'),
  );
  await page.reload();
  await waitFor(page, () => document.querySelector('[data-depth="1"]') !== null, undefined, 30_000);
  expect((await sidebarRows(page)).map((r) => r[0])).not.toContain('Sink');
  await click(page, 'Show Bathroom’s subcollections');
  await poll(
    async () => (await sidebarRows(page)).map((r) => r[0]),
    (n) => n.includes('Sink'),
  );
});

test('un-nests by a drop on the Collections head', async () => {
  await drag(ids.bed, '[data-section="collections"] .sb-section-head');
  await poll(
    () => depthOf('Bedroom'),
    (d) => d === 0,
  );
  await click(page, 'Undo');
  await poll(
    () => depthOf('Bedroom'),
    (d) => d === 1,
  );
});

test('the Collections head opens All collections', async () => {
  await page.evaluate(() =>
    document.querySelector<HTMLElement>('[data-section="collections"] .sb-section-head')!.click(),
  );
  await poll(
    () => page.evaluate(() => location.hash),
    (h) => h === '#/collections',
  );
});

test('breadcrumbs on Sink’s page open each level', async () => {
  await page.evaluate((id) => (location.hash = `#/c/${id}`), ids.sink);
  await waitFor(
    page,
    () => document.querySelector('[data-breadcrumbs]') !== null,
    undefined,
    20_000,
  );
  const crumbs = await page.evaluate(() =>
    [...document.querySelectorAll('[data-breadcrumbs] a')].map((a) => a.textContent),
  );
  expect(crumbs).toEqual(['Apartment', 'Bathroom']);
  await click(page, 'Bathroom', '[data-breadcrumbs] a');
  await poll(
    () => page.evaluate(() => location.hash),
    (h) => h === `#/c/${ids.bath}`,
  );
});
