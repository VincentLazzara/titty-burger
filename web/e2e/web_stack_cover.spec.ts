// e2e:web_stack_cover (AU-2, audit H1 "features that combine are tested only alone"): a stack of
// four with a member put on top by "Show on top", then reordered with the real gestures: Alt+← on
// a focused member, a pointer drag in the sheet, and ⌘Z. Each move stays where it was put (before
// the fix, the sheet sent an index in its cover-first order and the stack applied it to the
// stack_key order: the first move snapped back and the second did nothing), and the order
// survives a reload.
import { TestStack } from '@saver/extension/sync/testing/stack';
import { uuid7 } from '@saver/extension/sync/hlc';
import type { Page } from 'puppeteer-core';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { poll, signIn, startWeb, waitFor, type WebHarness } from './harness';
import { seedLibrary, type Seeded } from './seed';

const stack = new TestStack();
let seeded: Seeded;
let web: WebHarness;
let page: Page;
let stackId = '';
/** The audit's D, C, B, A: four pictures in stack order. */
let D = '';
let C = '';
let B = '';
let A = '';

beforeAll(async () => {
  seeded = await seedLibrary(stack, 'web-stack-cover');
  const { account, ids } = seeded;
  [D, C, B, A] = [ids.tram, ids.chair, ids.tiles, ids.lamp];
  stackId = uuid7();
  await account.write('stacks', stackId, { origin: 'manual', name: 'Audit four' });
  const keys = ['F', 'G', 'H', 'I'];
  for (const [i, id] of [D, C, B, A].entries()) {
    await account.write('items', id, { stack_id: stackId, stack_key: keys[i] });
  }
  await account.sync();
  web = await startWeb();
  page = await web.open('#/type/images');
  await page.setViewport({ width: 1280, height: 900 });
  await signIn(page, seeded.user);
});

afterAll(async () => {
  await web?.close();
  if (seeded) await stack.deleteUser(seeded.user.id).catch(() => undefined);
});

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

const memberOrder = () =>
  page.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>('[data-stack-sheet] [data-member]')].map(
      (e) => e.dataset.member!,
    ),
  );

/** Waits for the order, then checks it holds a while: a move that snaps back fails here. */
async function orderStays(want: string[]): Promise<void> {
  await waitFor(
    page,
    (w) =>
      [...document.querySelectorAll<HTMLElement>('[data-stack-sheet] [data-member]')]
        .map((e) => e.dataset.member)
        .join() === w,
    want.join(),
  );
  await pause(1200);
  expect(await memberOrder()).toEqual(want);
}

async function centerOf(id: string): Promise<{ x: number; y: number }> {
  const box = await (await page.$(`[data-stack-sheet] [data-member="${id}"]`))!.boundingBox();
  return { x: box!.x + box!.width / 2, y: box!.y + box!.height / 2 };
}

async function altArrow(id: string, key: 'ArrowLeft' | 'ArrowRight'): Promise<void> {
  // Focus is not the gesture under test; the key press is a real one.
  await page.evaluate(
    (m) => document.querySelector<HTMLElement>(`[data-stack-sheet] [data-member="${m}"]`)!.focus(),
    id,
  );
  await page.keyboard.down('Alt');
  await page.keyboard.press(key);
  await page.keyboard.up('Alt');
}

test('after Show on top, Alt+←, a drag and ⌘Z each keep the order they show', async () => {
  await page.waitForSelector(`[data-stack="${stackId}"] [data-item]`, { timeout: 30_000 });
  // A real click on the tile's picture, below its hover bar (which sits over the middle).
  const el = (await page.$(`[data-stack="${stackId}"] [data-item]`))!;
  await el.scrollIntoView();
  const tile = (await el.boundingBox())!;
  await page.mouse.click(tile.x + tile.width / 2, tile.y + tile.height * 0.85);
  await waitFor(page, () => document.querySelector('[data-stack-sheet]') !== null, undefined);
  await orderStays([D, C, B, A]);

  // 2. "Show on top" on the third member, with the pointer.
  await page.hover(`[data-stack-sheet] [data-member="${B}"]`);
  await page.click(`[data-stack-sheet] [data-member="${B}"] button[aria-label="Show on top"]`);
  await orderStays([B, D, C, A]);

  // 3. Alt+← on A: it goes before C and stays there.
  await altArrow(A, 'ArrowLeft');
  await orderStays([B, D, A, C]);

  // 4. Alt+← on C: it goes before A.
  await altArrow(C, 'ArrowLeft');
  await orderStays([B, D, C, A]);

  // 5. A real pointer drag: A onto D goes before it.
  const from = await centerOf(A);
  const to = await centerOf(D);
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  for (let i = 1; i <= 12; i++) {
    await page.mouse.move(from.x + ((to.x - from.x) * i) / 12, from.y + ((to.y - from.y) * i) / 12);
    await pause(16);
  }
  await page.mouse.up();
  await orderStays([B, A, D, C]);

  // 6. ⌘Z puts the drag back.
  await page.keyboard.down('Meta');
  await page.keyboard.press('z');
  await page.keyboard.up('Meta');
  await orderStays([B, D, C, A]);

  // 7. Alt+← on D, above the cover: D is on top now, the cover.
  await altArrow(D, 'ArrowLeft');
  await orderStays([D, B, C, A]);

  // The server has it (D is the cover); a reload shows the same order.
  await poll(
    () => stack.select('stacks', { id: `eq.${stackId}` }),
    (rows) => rows.length === 1 && rows[0].cover_item_id === D,
  );
  await page.reload();
  await waitFor(
    page,
    () => document.querySelector('[data-stack-sheet]') !== null,
    undefined,
    30_000,
  );
  await orderStays([D, B, C, A]);
});
