// e2e:web_subcollection_bento (2026-11-29, the user: "subcollections should not scroll. should be
// bento layout, resize to fit. other stuff should resize too to optimal layout"): a parent page's
// subcollections are a bento that fits the page's width at every count. Parents with 1, 2, 3, 4,
// 5, 6, 7 and 10 children at 1440, 1024, 700 and 390 px: nothing scrolls sideways, the cards span
// the bento from edge to edge, every row of cards is full (no part-empty last row), the reading
// order is the sidebar's (and so the tab order), every card is big enough to read and its name
// stays inside it, on a theme card and on a cover (the hero and the third card wear one).
// SHOTS_DIR=<dir> also saves each page's bento at each width.
import { uuid7 } from '@saver/extension/sync/hlc';
import { TestStack } from '@saver/extension/sync/testing/stack';
import { join } from 'node:path';
import { mkdirSync } from 'node:fs';
import type { Page } from 'puppeteer-core';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { signIn, startWeb, waitFor, type WebHarness } from './harness';
import { seedLibrary, type Seeded } from './seed';

const stack = new TestStack();
let seeded: Seeded;
let web: WebHarness | undefined;
let page: Page;
const parents = new Map<number, string>();

const COUNTS = [1, 2, 3, 4, 5, 6, 7, 10];
const WIDTHS = [1440, 1024, 700, 390];
const ROOMS = [
  'Bathroom',
  'Wall Decor',
  'Organization',
  'Kitchen and dining',
  'Bedroom',
  'Office',
  'Hall',
  'Garden',
  'Garage',
  'Laundry',
];
const SHOTS = process.env.SHOTS_DIR;

beforeAll(async () => {
  seeded = await seedLibrary(stack, 'web-subcollection-bento');
  const { account, ids } = seeded;
  const pictures = ['lamp', 'tiles', 'chair', 'tram', 'plant', 'rug'].map((r) => ids[r]);
  // The first card (the hero) and the third wear a cover: a portrait and a landscape picture.
  const covers: [string, string][] = [];
  for (const [p, n] of COUNTS.entries()) {
    const parent = uuid7();
    parents.set(n, parent);
    await account.write('collections', parent, {
      name: `Bento ${n}`,
      sort_key: `C${p}`,
      parent_id: null,
    });
    for (let i = 0; i < n; i++) {
      const child = uuid7();
      await account.write('collections', child, {
        name: ROOMS[i],
        sort_key: String.fromCharCode(66 + i),
        parent_id: parent,
      });
      // Some prints on most cards; Wall Decor is empty, as in the user's Apartment.
      if (i !== 1)
        for (let k = 0; k < (i % 3) + 1; k++)
          await account.addToCollection(pictures[(i + k) % pictures.length], child);
      if (i === 0) covers.push([child, pictures[0]]);
      if (i === 2) covers.push([child, pictures[3]]);
    }
  }
  await account.sync();
  web = await startWeb();
  page = await web.open(`#/c/${parents.get(3)}`);
  await page.setViewport({ width: 1440, height: 1000 });
  await signIn(page, seeded.user);
  await waitFor(
    page,
    () => document.querySelector('.page-children-bento') !== null,
    undefined,
    30_000,
  );
  // A card's cover is this browser's preference (prefs/db.ts), kept with the others.
  await page.evaluate(
    async ({ uid, covers: list }) => {
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const r = indexedDB.open(`saver-web-prefs-${uid}`);
        r.onsuccess = () => resolve(r.result);
        r.onerror = () => reject(r.error);
      });
      const tx = db.transaction('prefs', 'readwrite');
      const store = tx.objectStore('prefs');
      const rec = await new Promise<{ value?: Record<string, unknown> } | undefined>((resolve) => {
        const g = store.get('prefs');
        g.onsuccess = () => resolve(g.result as never);
      });
      const value = { ...(rec?.value ?? {}) };
      const collections = { ...((value.collections as Record<string, object>) ?? {}) };
      for (const [c, item] of list) collections[c] = { ...collections[c], cover: item };
      store.put({ key: 'prefs', value: { ...value, collections } });
      await new Promise((resolve) => (tx.oncomplete = resolve));
      db.close();
    },
    { uid: seeded.user.id, covers },
  );
  await page.reload();
  await waitFor(
    page,
    () => document.querySelector('.home-card.is-cover') !== null,
    undefined,
    30_000,
  );
});

afterAll(async () => {
  await web?.close();
  if (seeded) await stack.deleteUser(seeded.user.id).catch(() => undefined);
});

interface Measured {
  width: number;
  gap: number;
  scroll: number[];
  cards: { id: string; x: number; y: number; w: number; h: number; name: number[] | null }[];
}

const measure = (n: number) =>
  page.evaluate((count) => {
    const strip = document.querySelector<HTMLElement>('[data-children-strip]')!;
    const bento = strip.querySelector<HTMLElement>('.page-children-bento')!;
    const b = bento.getBoundingClientRect();
    const cards = [...bento.querySelectorAll<HTMLElement>('[data-collection-card]')].map((e) => {
      const r = e.getBoundingClientRect();
      const t = e.querySelector('.home-card-name, .home-card-mast')?.getBoundingClientRect();
      return {
        id: e.getAttribute('data-collection-card')!,
        x: r.left - b.left,
        y: r.top - b.top,
        w: r.width,
        h: r.height,
        name: t ? [t.left - r.left, t.top - r.top, t.width, t.height] : null,
      };
    });
    return {
      count,
      width: b.width,
      gap: parseFloat(getComputedStyle(bento).columnGap),
      scroll: [bento.scrollWidth, bento.clientWidth, strip.scrollWidth, strip.clientWidth],
      cards,
    };
  }, n) as Promise<Measured>;

async function open(n: number) {
  await page.evaluate((h) => (location.hash = h), `#/c/${parents.get(n)}`);
  await waitFor(
    page,
    (count) =>
      document.querySelectorAll('.page-children-bento [data-collection-card]').length === count,
    n,
  );
  // Out of the cards' way: a hovered card lifts.
  await page.mouse.move(2, 2);
  await new Promise((r) => setTimeout(r, 400));
}

test.each(WIDTHS)(
  'fits the page at %i px with 1 to 10 subcollections',
  async (width) => {
    await page.setViewport({ width, height: width < 600 ? 844 : 1000 });
    if (SHOTS) mkdirSync(SHOTS, { recursive: true });
    for (const n of COUNTS) {
      await open(n);
      const m = await measure(n);
      const at = `${n} at ${width}`;
      expect(m.cards, at).toHaveLength(n);
      // No sideways scroll.
      expect(m.scroll[0], at).toBeLessThanOrEqual(m.scroll[1] + 1);
      expect(m.scroll[2], at).toBeLessThanOrEqual(m.scroll[3] + 1);
      // Edge to edge.
      expect(Math.min(...m.cards.map((c) => c.x)), at).toBeLessThan(1);
      expect(Math.abs(Math.max(...m.cards.map((c) => c.x + c.w)) - m.width), at).toBeLessThan(1.5);
      // Every band of cards is full: its cards and the gaps between them make the bento's width.
      const edges = [...new Set(m.cards.flatMap((c) => [c.y, c.y + c.h].map(Math.round)))].sort(
        (a, b) => a - b,
      );
      for (let i = 0; i + 1 < edges.length; i++) {
        // A band no taller than the gap is the gap between two rows (a tall card crosses it).
        if (edges[i + 1] - edges[i] <= m.gap + 1) continue;
        const mid = (edges[i] + edges[i + 1]) / 2;
        const across = m.cards.filter((c) => c.y < mid && mid < c.y + c.h);
        const used = across.reduce((s, c) => s + c.w, 0) + m.gap * (across.length - 1);
        expect(Math.abs(used - m.width), `${at}, band ${edges[i]}–${edges[i + 1]}`).toBeLessThan(2);
      }
      // Reading order (top to bottom, left to right) is the DOM's, so the tab order matches.
      const reading = [...m.cards]
        .sort((a, b) => Math.round(a.y) - Math.round(b.y) || a.x - b.x)
        .map((c) => c.id);
      expect(reading, at).toEqual(m.cards.map((c) => c.id));
      for (const c of m.cards) {
        expect(c.h, at).toBeGreaterThanOrEqual(110);
        expect(c.w, at).toBeGreaterThanOrEqual(140);
        // The name is inside its card.
        expect(c.name, at).not.toBeNull();
        const [x, y, w, h] = c.name!;
        expect(x, at).toBeGreaterThanOrEqual(0);
        expect(y, at).toBeGreaterThanOrEqual(0);
        expect(x + w, at).toBeLessThanOrEqual(c.w + 1);
        expect(y + h, at).toBeLessThanOrEqual(c.h + 1);
      }
      if (SHOTS) {
        const box = await page.evaluate(() => {
          const s = document.querySelector('[data-children-strip]')!;
          s.scrollIntoView({ block: 'start' });
          const r = s.getBoundingClientRect();
          return { x: r.left, y: r.top, width: r.width, height: r.height };
        });
        await page.screenshot({
          path: join(SHOTS, `bento-${n}-${width}.png`) as `${string}.png`,
          clip: {
            x: Math.max(0, box.x - 8),
            y: Math.max(0, box.y - 8),
            width: box.width + 16,
            height: box.height + 16,
          },
        });
      }
    }
  },
  180_000,
);
