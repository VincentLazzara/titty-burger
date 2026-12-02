// e2e:web_card_touch (round 3, v1-cards; H4 of the feedback of 2026-12-01): on a touch screen the
// cards' controls appear on intent, as the user's rule for all chrome says ("Not on by default").
// Until round 3, `(hover: none)` showed every card's hover bar and select circle at rest. At
// 390 px in Firefox with touch prefs (a coarse pointer that cannot hover): no bar or select circle
// shows at rest; a real long-press (page.touchscreen, held still) shows that card's bar and circle
// only; a press elsewhere lets them go; a tap opens the item.
import { TestStack } from '@saver/extension/sync/testing/stack';
import type { Page } from 'puppeteer-core';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { signIn, startWeb, synced, waitFor, type WebHarness } from './harness';
import { seedCards, type CardLibrary } from './seed_cards';

const stack = new TestStack();
let seeded: CardLibrary;
let web: WebHarness | undefined;
let page: Page;

beforeAll(async () => {
  seeded = await seedCards(stack, 'web-card-touch');
  web = await startWeb({
    prefs: { 'ui.primaryPointerCapabilities': 1, 'ui.allPointerCapabilities': 1 },
  });
  page = await web.open();
  await page.setViewport({ width: 390, height: 844 });
  await signIn(page, seeded.user);
  await synced(page);
  await waitFor(
    page,
    () => document.querySelectorAll('#library-main [data-item].card-host').length >= 6,
    undefined,
    60_000,
  );
}, 600_000);

afterAll(async () => {
  await web?.close();
  if (seeded) await stack.deleteUser(seeded.user.id).catch(() => undefined);
});

/** The cards on screen whose bar or select circle shows (opacity over a half). */
const shown = (sel: string) =>
  page.evaluate((s) => {
    const out: string[] = [];
    for (const el of document.querySelectorAll<HTMLElement>(`#library-main ${s}`)) {
      const r = el.getBoundingClientRect();
      if (r.bottom < 0 || r.top > innerHeight || r.width === 0) continue;
      if (Number(getComputedStyle(el).opacity) > 0.5)
        out.push(el.closest('[data-item]')?.getAttribute('data-item') ?? '?');
    }
    return out;
  }, sel);

/** Where a finger would rest on the hero card: its picture, clear of its controls. */
async function heroPoint(): Promise<{ x: number; y: number; id: string }> {
  const id = seeded.ids.hero;
  await page.evaluate(
    (i) => document.querySelector(`[data-item="${i}"]`)?.scrollIntoView({ block: 'center' }),
    id,
  );
  await new Promise((r) => setTimeout(r, 600));
  const at = await page.evaluate((i) => {
    const r = document.querySelector(`[data-item="${i}"]`)!.getBoundingClientRect();
    return { x: r.left + r.width * 0.35, y: r.top + r.height * 0.3 };
  }, id);
  return { ...at, id };
}

test('the page is a touch screen: no hover, a coarse pointer', async () => {
  expect(await page.evaluate(() => matchMedia('(hover: none)').matches)).toBe(true);
  expect(await page.evaluate(() => matchMedia('(pointer: coarse)').matches)).toBe(true);
});

test('no card shows its bar or select circle at rest', async () => {
  await heroPoint();
  expect(await shown('.card-bar')).toEqual([]);
  expect(await shown('[data-select-circle]')).toEqual([]);
});

test('a long-press shows that card’s bar and select circle; a press elsewhere lets them go', async () => {
  const { x, y, id } = await heroPoint();
  // Held still past the hold (450 ms), let go before the grid's own long-press menu (700 ms).
  await page.touchscreen.touchStart(x, y);
  await new Promise((r) => setTimeout(r, 600));
  await page.touchscreen.touchEnd();
  await waitFor(
    page,
    (i) => {
      const bar = document.querySelector(`[data-item="${i}"] .card-bar`);
      return !!bar && getComputedStyle(bar).opacity === '1';
    },
    id,
  );
  expect(await shown('.card-bar')).toEqual([id]);
  expect(await shown('[data-select-circle]')).toEqual([id]);
  // The lift after the hold opened nothing.
  expect(await page.$('[role="dialog"][aria-modal]')).toBeNull();
  // A tap in the gap between the hero card and the card beside it: on the grid, on no card.
  const away = await page.evaluate((i) => {
    const hero = document.querySelector(`[data-item="${i}"]`)!.getBoundingClientRect();
    const beside = [...document.querySelectorAll('#library-main [data-item].card-host')]
      .map((c) => c.getBoundingClientRect())
      .find((r) => Math.abs(r.top - hero.top) < hero.height && Math.abs(r.left - hero.left) > 10);
    if (!beside) return null;
    const x =
      hero.left < beside.left ? (hero.right + beside.left) / 2 : (beside.right + hero.left) / 2;
    const y = Math.max(hero.top, beside.top) + 20;
    return document.elementFromPoint(x, y)?.closest('[data-item]') ? null : { x, y };
  }, id);
  expect(away).not.toBeNull();
  await page.touchscreen.tap(away!.x, away!.y);
  await waitFor(
    page,
    () => {
      const bars = [...document.querySelectorAll('#library-main .card-bar')];
      return bars.every((b) => Number(getComputedStyle(b).opacity) < 0.5);
    },
    undefined,
  );
  expect(await shown('.card-bar')).toEqual([]);
});

test('a tap opens the item', async () => {
  const { x, y } = await heroPoint();
  await page.touchscreen.tap(x, y);
  await waitFor(
    page,
    () => document.querySelector('[role="dialog"][aria-modal]') !== null,
    undefined,
  );
  expect(await page.evaluate(() => location.hash)).toContain(seeded.ids.hero);
});
