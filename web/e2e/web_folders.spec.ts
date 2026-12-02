// e2e:web_folders (WP-10.62): a parent page's subcollections as a stack of folders. Studio has
// five children, each with pictures of its own color; Customize › Subcollections › Folders draws
// one folder per child in order, colored from its pictures (auto), no two of them near in hue;
// the pointer on a folder greys the others and fans that child's three newest pictures; the gap
// between two folders of a row shows the folder behind, not the page; All collections draws the
// top-level collections as folders with their children as chips; a click opens the child's page;
// a touch screen (no hover) shows each folder's newest pictures as a strip under its name. The
// reach that fills a gap takes no pointer (pointing there wakes no folder); the last row stands
// only a short foot below the pitch (a lone "Lisbon trip" is no tall empty block); dragged items
// dropped on a folder or on one of its chips join that collection (R-28).
// SHOTS_DIR=<dir> also saves the stack at 1440 px light and dark, at rest and under the pointer,
// All collections light and dark, and at 390 px on a touch screen.
import { uuid7 } from '@saver/extension/sync/hlc';
import { TestStack } from '@saver/extension/sync/testing/stack';
import type { Page } from 'puppeteer-core';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { click, poll, signIn, startWeb, waitFor, type WebHarness } from './harness';
import { image, seedLibrary, type Seeded } from './seed';

const stack = new TestStack();
let seeded: Seeded;
let web: WebHarness | undefined;
let page: Page;
const ids: Record<string, string> = {};

/** Studio's children: name, hue, dominant color and how many pictures. */
const CHILDREN: [string, number, string, number][] = [
  ['Ceramics', 18, '#b5562f', 4],
  ['Textiles', 340, '#b8325c', 3],
  ['Botany', 110, '#4f8a2b', 3],
  ['Lighting', 45, '#c9a227', 2],
  ['Glassware', 205, '#2f6db8', 1],
];

beforeAll(async () => {
  seeded = await seedLibrary(stack, 'web-folders');
  const { account } = seeded;
  ids.studio = uuid7();
  await account.write('collections', ids.studio, {
    name: 'Studio',
    sort_key: 'B',
    parent_id: null,
  });
  let seed = 40;
  for (const [i, [name, hue, color, count]] of CHILDREN.entries()) {
    ids[name] = uuid7();
    await account.write('collections', ids[name], {
      name,
      sort_key: String.fromCharCode(66 + i),
      parent_id: ids.studio,
    });
    for (let k = 0; k < count; k++) {
      const id = uuid7();
      ids[`${name}${k}`] = id;
      await account.write('items', id, {
        type: 'image',
        title: `${name} ${k + 1}`,
        dominant_color: color,
      });
      await image(account, id, 640, 800, (hue + k * 14) % 360, seed++, true);
      await account.addToCollection(id, ids[name]);
      // One push per picture, so each one's created_at (the server's) is later than the last.
      await account.sync();
    }
  }
  await account.sync();
  await account.upload();
  await account.sync();
  web = await startWeb();
  page = await web.open(`#/c/${ids.studio}`);
  await page.setViewport({ width: 1440, height: 1000 });
  await signIn(page, seeded.user);
  await waitFor(
    page,
    () => document.querySelector('[data-children-strip]') !== null,
    undefined,
    30_000,
  );
});

afterAll(async () => {
  await web?.close();
  if (seeded) await stack.deleteUser(seeded.user.id).catch(() => undefined);
});

const folderIds = () =>
  page.evaluate(() =>
    [...document.querySelectorAll('[data-folders] [data-folder]')].map((e) =>
      e.getAttribute('data-folder'),
    ),
  );

async function shoot(name: string) {
  const dir = process.env.SHOTS_DIR;
  if (!dir) return;
  await new Promise((r) => setTimeout(r, 700));
  await page.screenshot({ path: `${dir}/${name}.png`, fullPage: false });
}

async function theme(name: 'light' | 'dark') {
  await page.evaluate((n) => (document.documentElement.dataset.theme = n), name);
  await new Promise((r) => setTimeout(r, 150));
}

/** Hue (degrees) of a #rrggbb. */
function hue(hex: string): number {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  const max = Math.max(r, g, b);
  const d = max - Math.min(r, g, b);
  if (d === 0) return 0;
  const h = max === r ? ((g - b) / d) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4;
  return (h * 60 + 360) % 360;
}

/**
 * Points in the gaps between two folders of a row, by what is painted first there: `page` (a
 * notch) or `reach` (a folder's reach). Most of a folder takes no pointer (its reach, its box
 * beside the tab), so the probe lets everything be hit while it looks. `step` px apart down each
 * gap.
 */
const gapPoints = (kind: 'page' | 'reach', step = 4) =>
  page.evaluate(
    (k, dy) => {
      const painted = (el: Element) => {
        if (el instanceof SVGElement) return el.tagName === 'path';
        const c = getComputedStyle(el).backgroundColor;
        return c !== 'transparent' && !/rgba\(.*,\s*0\)$/.test(c);
      };
      const probe = document.createElement('style');
      // What is painted, whether or not it takes the pointer (the folder's box and reach do not).
      probe.textContent = '[data-folders] * { pointer-events: auto !important; }';
      document.head.append(probe);
      const out: [number, number][] = [];
      const rows = [...document.querySelectorAll<HTMLElement>('[data-folders] .folders-row')];
      for (const row of rows.slice(1)) {
        const slots = [...row.querySelectorAll<HTMLElement>('.folder-slot')];
        for (let i = 1; i < slots.length; i++) {
          const left = slots[i - 1].getBoundingClientRect();
          const right = slots[i].getBoundingClientRect();
          const x = (left.right + right.left) / 2;
          for (let y = left.top + 2; y < left.bottom - 2; y += dy) {
            const top = document.elementsFromPoint(x, y).find(painted);
            const folder = top?.closest('[data-folder], .folder-under');
            if (k === 'page' ? !folder : top?.classList.contains('folder-under'))
              out.push([Math.round(x), Math.round(y)]);
          }
        }
      }
      probe.remove();
      return out;
    },
    kind,
    step,
  );
/** Points in the gaps where the page shows through: notches. Empty when every gap shows a folder. */
const notches = async () => (await gapPoints('page')).map(([x, y]) => `${x},${y}`);

/** The rows' pitch, the last row's folder height and how far the stack reaches below it (px). */
const lastRow = () =>
  page.evaluate(() => {
    const rows = [...document.querySelectorAll<HTMLElement>('[data-folders] .folders-row')];
    const top = (e: Element) => e.getBoundingClientRect().top;
    const last = rows.at(-1)!.querySelector<HTMLElement>('[data-folder]')!.getBoundingClientRect();
    const stack = document.querySelector<HTMLElement>('[data-folders]')!.getBoundingClientRect();
    return {
      rows: rows.length,
      lone: rows.at(-1)!.querySelectorAll('[data-folder]').length === 1,
      pitch: top(rows[1]) - top(rows[0]),
      height: last.height,
      below: stack.bottom - last.bottom,
    };
  });

/** Drags cards of `items` over `onto` (a selector); drops them unless `drop` is false. */
async function dragItems(items: string[], onto: string, drop = true) {
  await page.evaluate(
    (list, dst, d) => {
      const target = document.querySelector<HTMLElement>(dst)!;
      const r = target.getBoundingClientRect();
      const at = {
        clientX: r.left + r.width / 2,
        clientY: r.top + Math.min(r.height / 2, 40),
        bubbles: true,
        cancelable: true,
      };
      const w = window as unknown as { __drag?: DataTransfer };
      const dt = w.__drag ?? new DataTransfer();
      if (!w.__drag) dt.setData('application/x-saver-items', JSON.stringify({ ids: list }));
      w.__drag = dt;
      if (!d) {
        target.dispatchEvent(new DragEvent('dragenter', { ...at, dataTransfer: dt }));
        target.dispatchEvent(new DragEvent('dragover', { ...at, dataTransfer: dt }));
        return;
      }
      target.dispatchEvent(new DragEvent('drop', { ...at, dataTransfer: dt }));
      w.__drag = undefined;
    },
    items,
    onto,
    drop,
  );
}

test('Customize › Folders draws the children as folders, in order', async () => {
  await click(page, 'Customize');
  await waitFor(
    page,
    () => document.querySelector('[data-children-look-choice]') !== null,
    undefined,
  );
  await page.evaluate(() =>
    document.querySelector<HTMLElement>('[data-children-look-choice="folders"]')!.click(),
  );
  const got = await poll(folderIds, (f) => f.length === CHILDREN.length);
  expect(got).toEqual(CHILDREN.map(([name]) => ids[name]));
  // The colors are the children's own (auto): a warm first folder, a blue last one.
  const fills = await page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>('[data-folder]')].map((e) =>
      e.style.getPropertyValue('--fill'),
    ),
  );
  expect(new Set(fills).size).toBe(CHILDREN.length);
  const [r, , b] = [1, 3, 5].map((i) => parseInt(fills[4].slice(i, i + 2), 16));
  expect(b).toBeGreaterThan(r);
  // No two folders of the stack near in hue (28° less rounding), neighbours or not.
  const hues = fills.map(hue);
  for (let i = 0; i < hues.length; i++)
    for (let j = i + 1; j < hues.length; j++) {
      const d = Math.abs(hues[i] - hues[j]) % 360;
      expect(Math.min(d, 360 - d), `${fills[i]} ${fills[j]}`).toBeGreaterThanOrEqual(26);
    }
  // The count sits on the tab; there is no index.
  expect(await page.$eval('[data-folder] .folder-count', (e) => e.textContent)).toBe('4 items');
  expect(await page.$('[data-folder] .folder-index')).toBeNull();
  expect(await page.$eval('[data-folder] .folder-name', (e) => e.textContent)).toBe('Ceramics');
  // Close Customize.
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.keyboard.press('Escape');
  await waitFor(page, () => document.querySelector('[data-inspector-panel]') === null, undefined);
});

test('the gaps between folders show the folder behind, not the page', async () => {
  for (const width of [1440, 1100, 900]) {
    await page.setViewport({ width, height: 1000 });
    await poll(
      () => page.$eval('[data-folders]', (e) => e.getAttribute('data-cols')),
      (c) => c === '2',
    );
    await new Promise((r) => setTimeout(r, 300));
    expect(await notches(), `${width}`).toEqual([]);
  }
  // The probe sees a notch when there is one: without the folders' reach the page shows through.
  await page.setViewport({ width: 1440, height: 1000 });
  await page.evaluate(() => {
    const s = document.createElement('style');
    s.id = 'no-reach';
    s.textContent = '.folder-under { display: none !important; }';
    document.head.append(s);
  });
  expect((await notches()).length).toBeGreaterThan(0);
  await page.evaluate(() => document.getElementById('no-reach')?.remove());
});

test('a gap shows a folder’s reach, which wakes no folder', async () => {
  await page.setViewport({ width: 1440, height: 1000 });
  await new Promise((r) => setTimeout(r, 300));
  // The reach lies beside its folder on the slot (out of the lift and tilt) and takes no pointer.
  expect(
    await page.$$eval('[data-folders] .folder-under', (els) =>
      els.map((e) => [e.parentElement!.className, getComputedStyle(e).pointerEvents]),
    ),
  ).toEqual(CHILDREN.map(() => ['folder-slot', 'none']));
  const points = await gapPoints('reach', 1);
  expect(points.length).toBeGreaterThan(0);
  const anyActive = () =>
    page.evaluate(() => document.querySelector('[data-folders][data-active]') !== null);
  for (const [x, y] of [points[0], points.at(-1)!]) {
    // Nothing is active before: no folder under the pointer or holding focus.
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.mouse.move(5, 5);
    await poll(anyActive, (on) => !on);
    expect(await anyActive(), 'before').toBe(false);
    await page.mouse.move(x, y);
    await new Promise((r) => setTimeout(r, 150));
    expect(await anyActive(), `${x},${y}`).toBe(false);
  }
  await page.mouse.move(5, 5);
});

test('the last row stands a short foot below the pitch, not a tall block', async () => {
  // At rest: no folder lifted under the pointer or by focus.
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.mouse.move(5, 5);
  for (const width of [1440, 390]) {
    await page.setViewport({ width, height: 1000 });
    await poll(
      () => page.$eval('[data-folders]', (e) => e.getAttribute('data-cols')),
      (c) => c === (width === 390 ? '1' : '2'),
    );
    await new Promise((r) => setTimeout(r, 300));
    const m = await lastRow();
    expect(m.rows).toBeGreaterThan(1);
    // Five folders two to a row: Glassware alone at the foot.
    if (width === 1440) expect(m.lone).toBe(true);
    expect(m.height - m.pitch, `${width} ${JSON.stringify(m)}`).toBeGreaterThan(10);
    expect(m.height - m.pitch, `${width} ${JSON.stringify(m)}`).toBeLessThanOrEqual(32);
    // The stack ends with it: nothing hangs below the last folder but the padding.
    expect(m.below, `${width}`).toBeLessThanOrEqual(8);
  }
  await page.setViewport({ width: 1440, height: 1000 });
});

test('the pointer greys the others and fans the folder’s three newest pictures', async () => {
  await theme('light');
  const first = `[data-folder="${ids.Ceramics}"] .folder-name`;
  await page.mouse.move(5, 5);
  await shoot('folders-1440-light-rest');
  await page.hover(first);
  await waitFor(
    page,
    () => document.querySelector('[data-folders][data-active]') !== null,
    undefined,
  );
  const fan = await page.$$eval(`[data-folder="${ids.Ceramics}"] [data-folder-pic]`, (els) =>
    els.map((e) => e.getAttribute('data-folder-pic')),
  );
  expect(fan).toEqual([ids.Ceramics3, ids.Ceramics2, ids.Ceramics1]);
  const grey = await page.$eval(
    `[data-folder="${ids.Textiles}"]`,
    (e) => getComputedStyle(e).filter,
  );
  expect(grey).toContain('grayscale');
  await shoot('folders-1440-light');
  await theme('dark');
  await page.mouse.move(5, 5);
  await shoot('folders-1440-dark-rest');
  expect(await notches()).toEqual([]);
  await page.hover(`[data-folder="${ids.Botany}"] .folder-name`);
  await shoot('folders-1440-dark');
  await theme('light');
  await page.mouse.move(5, 5);
});

test('one folder to a row on a phone, with no sideways scroll', async () => {
  await page.setViewport({ width: 390, height: 844 });
  await poll(
    () => page.$eval('[data-folders]', (e) => e.getAttribute('data-cols')),
    (c) => c === '1',
  );
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await page.$eval('[data-folders]', (e) => e.scrollIntoView({ block: 'start' }));
  await shoot('folders-390-light');
  await page.setViewport({ width: 1440, height: 1000 });
});

test('All collections shows the top-level collections as folders, their children as chips', async () => {
  await page.evaluate(() => (location.hash = '#/collections'));
  await click(page, 'Folders', '[role="radio"]');
  const all = await poll(folderIds, (f) => f.includes(ids.studio));
  // The tree stays: Studio's children are not folders of their own but chips inside Studio's.
  for (const [name] of CHILDREN) expect(all).not.toContain(ids[name]);
  const chips = await page.$$eval(`[data-folder="${ids.studio}"] [data-folder-kid]`, (els) =>
    els.map((e) => [e.getAttribute('data-folder-kid'), e.getAttribute('href')]),
  );
  expect(chips).toEqual(CHILDREN.slice(0, 4).map(([name]) => [ids[name], `#/c/${ids[name]}`]));
  expect(
    await page.$eval(`[data-folder="${ids.studio}"] [data-folder-more]`, (e) =>
      e.getAttribute('data-folder-more'),
    ),
  ).toBe('1');
  // The checked option of the switch is filled: its pill differs from the group behind it.
  const [pill, group] = await page.$eval('.folders-switch', (g) => [
    getComputedStyle(g.querySelector('[data-seg-pill]')!).backgroundColor,
    getComputedStyle(g).backgroundColor,
  ]);
  expect(pill).not.toBe(group);
  await theme('light');
  await page.mouse.move(5, 5);
  // A lone last folder ("Lisbon trip") stands a short foot below the pitch, not a tall block.
  const m = await lastRow();
  expect(m.lone).toBe(true);
  expect(m.height - m.pitch, JSON.stringify(m)).toBeLessThanOrEqual(32);
  await shoot('collections-1440-light');
  await theme('dark');
  await shoot('collections-1440-dark');
  expect(await notches()).toEqual([]);
  await theme('light');
  // A chip opens its collection.
  await page.$eval(`[data-folder-kid="${ids.Textiles}"]`, (e) => (e as HTMLElement).click());
  await poll(
    () => page.evaluate(() => location.hash),
    (h) => h === `#/c/${ids.Textiles}`,
  );
  await page.evaluate((id) => (location.hash = `#/c/${id}`), ids.studio);
  await poll(folderIds, (f) => f.length === CHILDREN.length);
});

test('dragged items join the folder, or the chip, they are dropped on (R-28)', async () => {
  await page.evaluate(() => (location.hash = '#/collections'));
  await poll(folderIds, (f) => f.includes(seeded.ids.trip));
  const folder = `[data-folder="${seeded.ids.trip}"]`;
  await dragItems([ids.Glassware0], `${folder} .folder-link`, false);
  await waitFor(
    page,
    (sel) => document.querySelector(sel)?.hasAttribute('data-drop-over') === true,
    folder,
  );
  await dragItems([ids.Glassware0], `${folder} .folder-link`);
  const tripName = await page.$eval(`${folder} .folder-name`, (e) => e.textContent!);
  await waitFor(
    page,
    (text) => document.body.innerText.includes(text),
    `Added 1 item to ${tripName}`,
  );
  expect(await page.$eval(folder, (e) => e.hasAttribute('data-drop-over'))).toBe(false);
  // A chip is a target of its own: the drop joins Textiles, not Studio.
  const chip = `[data-folder-kid="${ids.Textiles}"]`;
  await dragItems([ids.Glassware0], chip, false);
  await waitFor(
    page,
    (sel) => document.querySelector(sel)?.hasAttribute('data-drop-over') === true,
    chip,
  );
  expect(
    await page.$eval(`[data-folder="${ids.studio}"]`, (e) => e.hasAttribute('data-drop-over')),
  ).toBe(false);
  await dragItems([ids.Glassware0], chip);
  await waitFor(page, (text) => document.body.innerText.includes(text), 'Added 1 item to Textiles');
  await page.evaluate((id) => (location.hash = `#/c/${id}`), ids.studio);
  await poll(folderIds, (f) => f.length === CHILDREN.length);
});

test('a click opens the child’s page', async () => {
  await page.$eval(`[data-folder="${ids.Botany}"] .folder-link`, (e) => (e as HTMLElement).click());
  await poll(
    () => page.evaluate(() => location.hash),
    (h) => h === `#/c/${ids.Botany}`,
  );
  expect(await page.evaluate(() => location.hash)).toBe(`#/c/${ids.Botany}`);
});

test('a touch screen shows each folder’s newest pictures as a strip under its name', async () => {
  // A new browser whose only pointer is coarse and cannot hover: (hover: none).
  await web?.close();
  web = await startWeb({
    prefs: { 'ui.primaryPointerCapabilities': 1, 'ui.allPointerCapabilities': 1 },
  });
  page = await web.open(`#/c/${ids.studio}`);
  await page.setViewport({ width: 390, height: 844 });
  await signIn(page, seeded.user);
  await waitFor(page, () => document.querySelector('[data-folders]') !== null, undefined, 30_000);
  expect(await page.evaluate(() => matchMedia('(hover: none)').matches)).toBe(true);
  await theme('light');
  await page.$eval('[data-folders]', (e) => e.scrollIntoView({ block: 'start' }));
  const strip = await poll(
    () =>
      page.$$eval(`[data-folder="${ids.Ceramics}"] [data-folder-thumb]`, (els) =>
        els.map((e) => e.getAttribute('data-folder-thumb')),
      ),
    (s) => s.length === 3,
  );
  expect(strip).toEqual([ids.Ceramics3, ids.Ceramics2, ids.Ceramics1]);
  expect(await page.$('[data-folder-pic]')).toBeNull();
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
  await shoot('folders-390-touch-light');
  await theme('dark');
  await shoot('folders-390-touch-dark');
});

// The strip mounts as its folder nears the screen: within 900 px of the main scroller's edge
// (FolderStack's useNear). Its observer took the window as its root; inside .main-scroll the
// scroller's clip comes first, so the margin never applied and a folder just below the fold got
// its strip only once it was on screen (round 2, 2026-11-29). vitest:folder_near checks the
// observer's options; this checks what a phone does, without scrolling.
test('on a touch screen a folder below the fold gets its strip before it is scrolled to', async () => {
  // A fresh page: no folder has come near yet.
  await page.reload();
  await waitFor(page, () => document.querySelector('[data-folders]') !== null, undefined, 30_000);
  const below = await page.evaluate(() => {
    const s = document.querySelector<HTMLElement>('.main-scroll')!;
    const bottom = s.getBoundingClientRect().bottom;
    return {
      scroll: s.scrollTop,
      folders: [...document.querySelectorAll<HTMLElement>('[data-folder]')]
        .map((f) => ({
          id: f.getAttribute('data-folder')!,
          gap: f.getBoundingClientRect().top - bottom,
        }))
        .filter((f) => f.gap > 0 && f.gap < 800),
    };
  });
  expect(below.scroll).toBe(0);
  // At 390 × 844 a folder starts below the fold, less than 900 px down: the case this checks.
  expect(below.folders.length).toBeGreaterThan(0);
  for (const { id } of below.folders) {
    const thumbs = await poll(
      () =>
        page
          .$$eval(`[data-folder="${id}"] [data-folder-thumb]`, (els) => els.length)
          .catch(() => 0),
      (n) => n > 0,
      8000,
    );
    expect(thumbs, `folder ${id}, below the fold`).toBeGreaterThan(0);
  }
  // Nothing scrolled: the strips came from the margin, not from being on screen.
  expect(await page.evaluate(() => document.querySelector('.main-scroll')!.scrollTop)).toBe(0);
});
