// e2e:web_short_rows (round 2, 2026-11-29, the user: "other stuff should resize too to optimal
// layout"): what round 1's fillLine left short now fills its width, at 1440 and 390 px.
//   - A masonry row of two pictures (a portrait and a landscape): one line, edge to edge.
//   - A row of only catalog tiles (a product and two lots): edge to edge, plates no wider than
//     2:1, or it scrolls where they do not fit (a phone).
//   - "Everything else" in masonry with three notes: three wider columns, edge to edge.
//   - A lone collection card block: the card spans its line.
// A real pointer drag reorders the masonry row and the catalog row (press, moves in steps,
// release): while the pointer stays in the row, the row's height never changes and the page does
// not scroll under it (dnd/hold.ts), and the drop lands where the pointer let go.
import { uuid7 } from '@saver/extension/sync/hlc';
import { TestStack } from '@saver/extension/sync/testing/stack';
import type { Page } from 'puppeteer-core';
import { afterAll, beforeAll, describe, expect, test } from 'vitest';
import { placeId } from '../src/core/page/ids';
import { poll, signIn, startWeb, waitFor, type WebHarness } from './harness';
import { seedLibrary, seedLots, type Seeded } from './seed';

const stack = new TestStack();
let seeded: Seeded;
let web: WebHarness | undefined;
let page: Page;
const ids: Record<string, string> = {};

const NOTES = ['Juliett doing hand thing', 'Circular trim around lights', 'Getting out of the tub'];

beforeAll(async () => {
  seeded = await seedLibrary(stack, 'web-short-rows');
  const { account } = seeded;
  Object.assign(ids, seeded.ids, await seedLots(account));
  ids.shelf = uuid7();
  ids.corner = uuid7();
  await account.write('collections', ids.shelf, { name: 'Shelf', sort_key: 'B', parent_id: null });
  await account.write('collections', ids.corner, {
    name: 'Reading corner',
    sort_key: 'B',
    parent_id: ids.shelf,
  });
  await account.addToCollection(ids.rug, ids.corner);
  const rows: [string, string, Record<string, unknown>, string[]][] = [
    ['pair', 'a', { title: 'Pair', layout: 'masonry' }, ['lamp', 'tiles']],
    ['shop', 'b', { title: 'Shop', layout: 'row' }, ['product', 'jacks', 'lampLot']],
  ];
  for (const [ref, key, props, members] of rows) {
    ids[ref] = uuid7();
    await account.write('page_blocks', ids[ref], {
      collection_id: ids.shelf,
      parent_id: null,
      kind: 'row',
      sort_key: key,
      block_props: props,
    });
    for (const [i, m] of members.entries()) {
      await account.addToCollection(ids[m], ids.shelf);
      await account.write('collection_places', placeId(ids.shelf, ids[m]), {
        collection_id: ids.shelf,
        item_id: ids[m],
        block_id: ids[ref],
        sort_key: 'abc'[i],
      });
    }
  }
  // A collection card block for the child, after the rows.
  await account.write('page_blocks', uuid7(), {
    collection_id: ids.shelf,
    parent_id: null,
    kind: 'collection',
    sort_key: 'c',
    block_props: { collection_id: ids.corner, size: 'm' },
  });
  // Three notes left for "Everything else" (masonry by default).
  for (const title of NOTES) {
    const id = uuid7();
    await account.write('items', id, { type: 'note', title });
    await account.editNote(id, `${title}, and a line more.`);
    await account.addToCollection(id, ids.shelf);
  }
  await account.sync();
  web = await startWeb();
  page = await web.open(`#/c/${ids.shelf}`);
  await page.setViewport({ width: 1440, height: 1000 });
  await signIn(page, seeded.user);
  await waitFor(
    page,
    (id) => document.querySelectorAll(`[data-container="${id}"] [data-cell]`).length === 3,
    ids.shop,
    30_000,
  );
});

afterAll(async () => {
  await web?.close();
  if (seeded) await stack.deleteUser(seeded.user.id).catch(() => undefined);
});

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

interface Cells {
  /** The container's box. */
  box: { left: number; right: number; top: number; height: number };
  /** Scrolls sideways (a row that overflows its width on a phone). */
  scrolls: boolean;
  cells: { id: string; left: number; right: number; top: number; w: number; h: number }[];
}

/** The cells of a container (a row id or `rest`) as they are on screen, in display order. */
async function cellsOf(container: string): Promise<Cells> {
  return page.evaluate((id) => {
    const el = document.querySelector<HTMLElement>(`[data-container="${id}"]`)!;
    el.scrollIntoView({ block: 'center' });
    const r = el.getBoundingClientRect();
    // A strip (One row, Two rows, Film) bleeds to the sheet's edge: its line starts and ends
    // its inset inside.
    const strip = el.hasAttribute('data-scrolls');
    const inset = strip ? parseFloat(getComputedStyle(el).getPropertyValue('--strip-inset')) : 0;
    const cells = [...el.querySelectorAll<HTMLElement>('[data-cell]')]
      .map((c) => {
        const b = c.getBoundingClientRect();
        return {
          id: c.getAttribute('data-cell')!,
          left: b.left,
          right: b.right,
          top: b.top,
          w: b.width,
          h: b.height,
        };
      })
      .sort((a, b) => a.top - b.top || a.left - b.left);
    return {
      box: { left: r.left + inset, right: r.right - inset, top: r.top, height: r.height },
      scrolls: strip && el.scrollWidth > el.clientWidth + 1,
      cells,
    };
  }, container);
}

/** The line's cells start at the container's left and the last one ends at its right. */
function expectEdgeToEdge(c: Cells, label: string) {
  const left = Math.min(...c.cells.map((x) => x.left));
  const right = Math.max(...c.cells.map((x) => x.right));
  expect(Math.abs(left - c.box.left), `${label} left`).toBeLessThanOrEqual(1.5);
  expect(Math.abs(right - c.box.right), `${label} right`).toBeLessThanOrEqual(1.5);
}

describe.each([1440, 390])('at %i px', (width) => {
  test('a short masonry row, a catalog row, "Everything else" and a collection card fill their width', async () => {
    await page.setViewport({ width, height: width < 600 ? 844 : 1000 });
    await pause(600);
    // No sideways scroll on the page.
    const sideways = await page.evaluate(() => {
      const s = document.querySelector<HTMLElement>('.main-scroll')!;
      return s.scrollWidth - s.clientWidth;
    });
    expect(sideways).toBeLessThanOrEqual(1);

    const pair = await cellsOf(ids.pair);
    expect(pair.cells).toHaveLength(2);
    expectEdgeToEdge(pair, 'masonry row');
    if (width >= 600) {
      // One line: both pictures side by side, the portrait whole up to 1.25× and cropped past it.
      expect(Math.abs(pair.cells[0].top - pair.cells[1].top)).toBeLessThanOrEqual(1);
    }

    const shop = await cellsOf(ids.shop);
    expect(shop.cells).toHaveLength(3);
    if (shop.scrolls) {
      // A phone: three plates do not fit; the row scrolls sideways, as rows do (ADR-0013).
      expect(width).toBeLessThan(600);
    } else {
      expectEdgeToEdge(shop, 'catalog row');
      const tops = new Set(shop.cells.map((c) => Math.round(c.top)));
      expect(tops.size).toBe(1);
      // The plates widen alike, no wider than 2:1 (a caption under each).
      const plates = await page.evaluate(
        (id) =>
          [
            ...document.querySelectorAll<HTMLElement>(`[data-container="${id}"] .catalog-plate`),
          ].map((p) => p.getBoundingClientRect().width / p.getBoundingClientRect().height),
        ids.shop,
      );
      for (const r of plates) expect(r).toBeLessThanOrEqual(2.05);
    }

    const rest = await cellsOf('rest');
    expect(rest.cells).toHaveLength(3);
    expectEdgeToEdge(rest, 'Everything else');

    const block = await page.evaluate(() => {
      const b = document.querySelector<HTMLElement>('[data-block-kind="collection"]')!;
      b.scrollIntoView({ block: 'center' });
      const card = b.querySelector<HTMLElement>('.home-card')!.getBoundingClientRect();
      const line = b.getBoundingClientRect();
      return { line: line.width, card: card.width, height: card.height };
    });
    expect(Math.abs(block.card - block.line)).toBeLessThanOrEqual(1);
    // As tall as the bento's lone card: a third of the line, 150 to 300 px.
    expect(block.height).toBeGreaterThanOrEqual(149);
    expect(block.height).toBeLessThanOrEqual(301);
  });
});

/**
 * Presses on a cell, moves in steps to `to` and, at every step, reads the row's height, the
 * main scroller's position and the row's order; lets go at the end.
 */
async function dragSampling(container: string, from: string, to: { x: number; y: number }) {
  const at = await page.evaluate(
    (c, f) => {
      const r = document
        .querySelector<HTMLElement>(`[data-container="${c}"] [data-cell="${f}"]`)!
        .getBoundingClientRect();
      return { x: r.left + r.width * 0.5, y: r.top + r.height * 0.5 };
    },
    container,
    from,
  );
  const read = () =>
    page.evaluate((c) => {
      const el = document.querySelector<HTMLElement>(`[data-container="${c}"]`)!;
      return {
        height: el.getBoundingClientRect().height,
        top: el.getBoundingClientRect().top,
        scroll: document.querySelector<HTMLElement>('.main-scroll')!.scrollTop,
        order: [...el.querySelectorAll('[data-cell]')]
          .sort(
            (a, b) =>
              a.getBoundingClientRect().left - b.getBoundingClientRect().left ||
              a.getBoundingClientRect().top - b.getBoundingClientRect().top,
          )
          .map((x) => x.getAttribute('data-cell')),
        lifted: document.querySelector('[data-lifted]') !== null,
      };
    }, container);
  const samples: Awaited<ReturnType<typeof read>>[] = [];
  await page.mouse.move(at.x, at.y);
  await page.mouse.down();
  try {
    const steps = 24;
    for (let i = 1; i <= steps; i++) {
      await page.mouse.move(at.x + ((to.x - at.x) * i) / steps, at.y + ((to.y - at.y) * i) / steps);
      await pause(30);
      samples.push(await read());
    }
    await pause(300);
    samples.push(await read());
  } finally {
    await page.mouse.up();
  }
  await pause(500);
  return samples;
}

describe('a drag in a short row that fills its width', () => {
  test.each([
    ['the masonry row', 'pair', ['lamp', 'tiles']],
    ['the catalog row', 'shop', ['product', 'jacks', 'lampLot']],
  ] as const)('reorders %s without resizing it mid-drag', async (_label, row, members) => {
    await page.setViewport({ width: 1440, height: 1000 });
    await pause(600);
    const first = ids[members[0]];
    const last = ids[members[members.length - 1]];
    const before = await cellsOf(ids[row]);
    expect(before.cells.map((c) => c.id)).toEqual(members.map((m) => ids[m]));
    // Into the last cell's right part: the first card goes last.
    const end = before.cells[before.cells.length - 1];
    const samples = await dragSampling(ids[row], first, {
      x: end.left + end.w * 0.85,
      y: end.top + end.h * 0.5,
    });
    const held = samples.filter((s) => s.lifted);
    expect(held.length).toBeGreaterThan(5);
    // The row keeps its height and place while the card moves in it; the page does not scroll.
    for (const s of held) {
      expect(Math.abs(s.height - before.box.height)).toBeLessThanOrEqual(1);
      expect(Math.abs(s.top - held[0].top)).toBeLessThanOrEqual(1);
      expect(s.scroll).toBe(held[0].scroll);
    }
    // The placeholder reached the end before the release.
    expect(held[held.length - 1].order[held[held.length - 1].order.length - 1]).toBe(first);
    const after = await poll(
      () => cellsOf(ids[row]),
      (c) => c.cells[c.cells.length - 1]?.id === first,
    );
    expect(after.cells.map((c) => c.id)).toEqual([...members.slice(1).map((m) => ids[m]), first]);
    expect(after.cells.map((c) => c.id)).toContain(last);
    // Still edge to edge after the drop.
    expectEdgeToEdge(after, `${row} after the drop`);
  });
});

// A reorder keeps a row's cards, so its height is the same in any build. A card dragged OUT of a
// short masonry row changes the row's card count, and the row lays itself out again: two cards
// were 405 px high, the one left is a 203 px feature card (review of round 2, 2026-11-29). The
// rows below rose under a resting pointer, the collection card block under the row aimed at came
// under it, the placeholder went home, the row grew back, and so on, about 7 times a second; a
// release at the wrong moment moved the card into the subcollection, off the page. The page's
// rows now keep their heights for the drag (dnd/hold.ts), so what is under a still pointer stays.
describe('a drag out of a short masonry row', () => {
  test('keeps the rows below still under a resting pointer and drops where it aimed', async () => {
    await page.setViewport({ width: 1440, height: 1400 });
    await pause(800);
    const shop = await cellsOf(ids.shop);
    await page.evaluate(() => document.querySelector('.main-scroll')!.scrollTo(0, 0));
    await pause(400);
    const moved = ids.lamp;
    const read = () =>
      page.evaluate(
        (p, s, item) => {
          // The row's block: its header and its field (the cards may lay out shorter inside it).
          const box = (id: string) => {
            const r = document
              .querySelector(`[data-container="${id}"]`)!
              .closest('[data-block]')!
              .getBoundingClientRect();
            return { top: r.top, height: r.height };
          };
          const ph = document
            .querySelector(`[data-cell="${item}"] .page-placeholder`)
            ?.closest('[data-container]')
            ?.getAttribute('data-container');
          return {
            pair: box(p),
            shop: box(s),
            holder: ph === p ? 'pair' : ph === s ? 'shop' : (ph ?? 'none'),
            aside: document.querySelector('[data-lifted][data-aside]') !== null,
            lifted: document.querySelector('[data-lifted]') !== null,
            // The card in the hand and its place, as wide as they are drawn.
            card:
              document.querySelector('[data-lifted] .page-lifted-card')?.getBoundingClientRect()
                .width ?? null,
            slot:
              document
                .querySelector(`[data-cell="${item}"] .page-placeholder`)
                ?.getBoundingClientRect().width ?? null,
          };
        },
        ids.pair,
        ids.shop,
        moved,
      );
    const centre = (c: string, f: string) =>
      page.evaluate(
        (container, cell) => {
          const r = document
            .querySelector(`[data-container="${container}"] [data-cell="${cell}"]`)!
            .getBoundingClientRect();
          return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
        },
        c,
        f,
      );
    const start = await read();
    const from = await centre(ids.pair, moved);
    // The middle of the catalog row's second card.
    const aim = await centre(ids.shop, shop.cells[1].id);
    const moving: Awaited<ReturnType<typeof read>>[] = [];
    const still: Awaited<ReturnType<typeof read>>[] = [];
    await page.mouse.move(from.x, from.y);
    await page.mouse.down();
    try {
      const steps = 30;
      for (let i = 1; i <= steps; i++) {
        await page.mouse.move(
          from.x + ((aim.x - from.x) * i) / steps,
          from.y + ((aim.y - from.y) * i) / steps,
        );
        await pause(30);
        moving.push(await read());
      }
      // The pointer rests on the card it aimed at for two seconds.
      for (let i = 0; i < 40; i++) {
        await pause(50);
        still.push(await read());
      }
      if (process.env.E2E_OUT)
        await page.screenshot({ path: `${process.env.E2E_OUT}/short-rows-drag-out.png` });
    } finally {
      await page.mouse.up();
    }
    expect(moving.filter((s) => s.lifted).length).toBeGreaterThan(5);
    // And the card in the hand stays the size of its place. Its review saw it drawn at up to
    // about 2.5 times that, its badges 100 px across: while the place flipped between a 594 px
    // and a 240 px row, LiftedCard eased its size from each to the next and never arrived. After
    // a second of rest any easing is over; the lift itself grows it 1.04× and tilts it 1.5°.
    const rested = still.slice(20).filter((s) => s.card !== null && s.slot !== null);
    expect(rested.length).toBeGreaterThan(10);
    for (const s of rested)
      expect(s.card!, 'the lifted card is the size of its place').toBeLessThanOrEqual(
        s.slot! * 1.15,
      );
    // While it rests: the placeholder stays in the row aimed at, nothing above it moves, and no
    // subcollection lights up (the card would go into it).
    const holders = still.map((s) => s.holder);
    expect(new Set(holders), holders.join(',')).toEqual(new Set(['shop']));
    for (const s of still) {
      expect(Math.abs(s.shop.top - start.shop.top), 'the catalog row stays').toBeLessThanOrEqual(1);
      expect(s.pair.height, 'the row it left keeps its height').toBeGreaterThanOrEqual(
        start.pair.height - 1,
      );
      expect(s.aside).toBe(false);
    }
    // Nor while it moved: the catalog row never rose under it.
    for (const s of moving) expect(Math.abs(s.shop.top - start.shop.top)).toBeLessThanOrEqual(1);
    // It drops where it aimed: into the catalog row, not into "Reading corner".
    const after = await poll(
      () => cellsOf(ids.shop),
      (c) => c.cells.some((x) => x.id === moved),
    );
    expect(after.cells.map((c) => c.id)).toContain(moved);
    expect((await cellsOf(ids.pair)).cells.map((c) => c.id)).not.toContain(moved);
    // Let go, the row it left lays itself out again: its one card fills the line.
    expectEdgeToEdge(await cellsOf(ids.pair), 'pair after the card left');
    const corner = await page.evaluate(
      () => document.querySelector('[data-block-kind="collection"] .home-card')?.textContent ?? '',
    );
    expect(corner).toMatch(/1 item/i);
  });

  // The row's one card left is a feature card: its cell spans the line, its picture is drawn at
  // its own width with its words beside it. Picked up, it lifts at the size it is drawn, not as
  // a banner as wide as the line (the cell's box), and its placeholder is the picture's size.
  test('lifts a feature card at the size of its picture, not of its line', async () => {
    await page.evaluate(() => document.querySelector('.main-scroll')!.scrollTo(0, 0));
    await pause(400);
    const shown = await page.evaluate((c) => {
      const cell = document.querySelector<HTMLElement>(`[data-container="${c}"] [data-cell]`)!;
      const pic = cell
        .querySelector<HTMLElement>('[data-feature] .card-host')!
        .getBoundingClientRect();
      return {
        id: cell.getAttribute('data-cell')!,
        cell: cell.getBoundingClientRect().width,
        w: pic.width,
        h: pic.height,
        x: pic.left + pic.width / 2,
        y: pic.top + pic.height / 2,
      };
    }, ids.pair);
    expect(shown.cell).toBeGreaterThan(2 * shown.w);
    const lifted = () =>
      page.evaluate((id) => {
        const card = document.querySelector('[data-lifted] .page-lifted-card');
        const ph = document.querySelector<HTMLElement>(`[data-cell="${id}"] .page-placeholder`);
        return {
          card: card ? card.getBoundingClientRect().width : null,
          holder: ph ? ph.getBoundingClientRect().width : null,
        };
      }, shown.id);
    const seen: Awaited<ReturnType<typeof lifted>>[] = [];
    await page.mouse.move(shown.x, shown.y);
    await page.mouse.down();
    try {
      for (let i = 1; i <= 12; i++) {
        await page.mouse.move(shown.x + i * 3, shown.y + i * 2);
        await pause(40);
      }
      for (let i = 0; i < 10; i++) {
        await pause(60);
        seen.push(await lifted());
      }
      // Put back where it was: Escape ends the drag with no move.
      await page.keyboard.press('Escape');
    } finally {
      await page.mouse.up();
    }
    const cards = seen.map((s) => s.card).filter((w): w is number => w !== null);
    expect(cards.length).toBeGreaterThan(3);
    // The lift tilts and grows it a little (1.04×, 1.5°): never anywhere near the line's width.
    for (const w of cards) expect(w).toBeLessThanOrEqual(shown.w * 1.15);
    for (const s of seen) if (s.holder !== null) expect(s.holder).toBeLessThanOrEqual(shown.w + 1);
  });
});
