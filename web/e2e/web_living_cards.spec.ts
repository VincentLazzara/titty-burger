// e2e:web_living_cards (WP-10.13, ADR-0013 §4): every item surface reacts. Hovering a card lifts
// it (its frame's transform changes) and shows its hover bar; a product's catalog card (WP-10.19)
// lifts its picture 3px and not the card; a film frame and a list row react; with reduced motion
// nothing moves, and the bar still shows.
import { TestStack } from '@saver/extension/sync/testing/stack';
import type { Page } from 'puppeteer-core';
import { afterAll, beforeAll, expect, test } from 'vitest';
import {
  click,
  findCard,
  hover as pointAt,
  poll,
  press,
  signIn,
  startWeb,
  synced,
  waitFor,
  type WebHarness,
} from './harness';
import { seedLibrary, type Seeded } from './seed';

const stack = new TestStack();
let seeded: Seeded;
let web: WebHarness | undefined;
let page: Page;

beforeAll(async () => {
  seeded = await seedLibrary(stack, 'web-living-cards');
  web = await startWeb();
  page = await web.open('#/all');
  await signIn(page, seeded.user);
  // The first sync's rows still move the cards (round 2: the hover lift's flake).
  await synced(page);
});

afterAll(async () => {
  await web?.close();
  if (seeded) await stack.deleteUser(seeded.user.id).catch(() => undefined);
});

const LAMP = 'Brass reading lamp';
const CURTAIN = 'Linen curtain, oat';

/** The vertical offset of an element's transform, in px (0 when it has none). */
const liftOf = (sel: string) =>
  page.evaluate((s) => {
    const el = document.querySelector<HTMLElement>(s);
    if (!el) return null;
    const transform = getComputedStyle(el).transform;
    return transform === 'none' ? 0 : new DOMMatrixReadOnly(transform).m42;
  }, sel);

/** A grid card's frame, by the card's title (the frame is what lifts). */
const cardOf = (title: string) => `[data-item][aria-label="${title.replaceAll('"', '\\"')}"]`;
const frameOf = (title: string) => `${cardOf(title)} .card-frame`;

/** Moves the pointer away from every card, so none is hovered. */
async function leave() {
  await page.mouse.move(1, 1);
}

/** Picks a layout in the Display panel (WP-10.23: the Layout button, then its tile). */
async function chooseLayout(layout: 'grid' | 'list' | 'film') {
  await click(page, 'Layout', '[data-display-bar] button');
  await waitFor(page, () => document.querySelector('[data-display-panel]') !== null, undefined);
  await press(page, `[data-layout-tile="${layout}"]`);
  await page.keyboard.press('Escape');
  await waitFor(page, () => document.querySelector('[data-display-panel]') === null, undefined);
}

/**
 * Puts the pointer on the card once it has landed. The grid slides its cards to new places when
 * rows arrive or the layout changes; page.hover() jumped onto a card mid-slide, the card slid on
 * out from under the still pointer, and the lift never came (1 in 5 full runs; round 2 found 2 to
 * 4 in 14 fresh browsers). The harness's hover waits until the card is still, then moves in steps.
 */
async function hover(sel: string) {
  await waitFor(page, (s) => document.querySelector(s) !== null, sel);
  await pointAt(page, sel);
}

test('a card lifts under the pointer and shows its hover bar', async () => {
  await findCard(page, LAMP);
  const frame = frameOf(LAMP);
  await leave();
  expect(await liftOf(frame)).toBe(0);
  const barHidden = await page.evaluate(
    (s) =>
      getComputedStyle(
        document.querySelector(s)!.closest('[data-item]')!.querySelector('[data-card-bar]')!,
      ).opacity,
    frame,
  );
  expect(barHidden).toBe('0');

  await hover(frame);
  await waitFor(
    page,
    (s) => {
      const el = document.querySelector<HTMLElement>(s);
      const t = el ? getComputedStyle(el).transform : 'none';
      return t !== 'none' && new DOMMatrixReadOnly(t).m42 < -2;
    },
    frame,
  );
  await waitFor(
    page,
    (s) => {
      const bar = document
        .querySelector(s)
        ?.closest('[data-item]')
        ?.querySelector('[data-card-bar]');
      return bar ? getComputedStyle(bar).opacity === '1' : false;
    },
    frame,
  );
  // The bar carries the card's own actions (the lamp is a favorite with a source).
  const labels = await page.evaluate(
    (s) =>
      [
        ...document
          .querySelector(s)!
          .closest('[data-item]')!
          .querySelectorAll('[data-card-bar] [aria-label]'),
      ].map((e) => e.getAttribute('aria-label')),
    frame,
  );
  expect(labels).toEqual(
    expect.arrayContaining(['Open the source', 'Unfavorite', 'Add to collection', 'More']),
  );
  await leave();
  await waitFor(
    page,
    (s) => {
      const el = document.querySelector<HTMLElement>(s);
      return el ? getComputedStyle(el).transform === 'none' : false;
    },
    frame,
  );
});

test('a hover-bar button never opens the card', async () => {
  const frame = frameOf('Bent plywood chair');
  await findCard(page, 'Bent plywood chair');
  await hover(frame);
  const favorite = `${cardOf('Bent plywood chair')} [data-card-bar] [data-action="favorite"]`;
  await waitFor(
    page,
    (s) => {
      const el = document.querySelector(s);
      return el ? getComputedStyle(el).pointerEvents !== 'none' : false;
    },
    favorite,
  );
  await press(page, favorite);
  await waitFor(
    page,
    (s) => document.querySelector(s)?.getAttribute('aria-pressed') === 'true',
    favorite,
  );
  expect(await page.evaluate(() => location.hash.includes('item='))).toBe(false);
  expect(
    await page.evaluate(() => document.querySelector('[role="dialog"][aria-modal]') === null),
  ).toBe(true);
  // Put it back for the other tests.
  await press(page, favorite);
  await waitFor(
    page,
    (s) => document.querySelector(s)?.getAttribute('aria-pressed') === 'false',
    favorite,
  );
});

test('a product card lifts its picture 3px, not the card, with its price in the caption', async () => {
  await leave();
  await findCard(page, CURTAIN);
  const frame = frameOf(CURTAIN);
  const picture = `${cardOf(CURTAIN)} .catalog-lift`;
  expect(await liftOf(picture)).toBe(0);
  await hover(frame);
  await waitFor(
    page,
    (s) => {
      const el = document.querySelector<HTMLElement>(s);
      const t = el ? getComputedStyle(el).transform : 'none';
      return t !== 'none' && Math.abs(new DOMMatrixReadOnly(t).m42 + 3) < 0.5;
    },
    picture,
  );
  expect(await liftOf(frame)).toBe(0);
  expect(
    await page.evaluate(
      (s) => document.querySelector(`${s} [data-catalog-caption] [data-price]`)?.textContent,
      cardOf(CURTAIN),
    ),
  ).toBe('$89'); // a catalog caption drops ".00" (phase-6 QA #8)
  // One control per corner: the select circle is not under the price (it is in the caption).
  expect(
    await page.evaluate(
      (s) => document.querySelector(`${s} .catalog-plate [data-price]`) === null,
      cardOf(CURTAIN),
    ),
  ).toBe(true);
  await leave();
  await waitFor(
    page,
    (s) => getComputedStyle(document.querySelector(s)!).transform === 'none',
    picture,
  );
});

test('a film frame rises under the pointer and shows its title', async () => {
  await leave();
  await chooseLayout('film');
  await waitFor(
    page,
    () => document.querySelector('[data-view="film"] [data-item]') !== null,
    undefined,
  );
  const frame = `[data-view="film"] [data-item][aria-label="${LAMP}"]`;
  await waitFor(page, (s) => document.querySelector(s) !== null, frame);
  expect(await liftOf(frame)).toBe(0);
  await hover(frame);
  await waitFor(
    page,
    (s) => {
      const el = document.querySelector<HTMLElement>(s);
      if (!el) return false;
      const style = getComputedStyle(el);
      return (
        style.transform !== 'none' &&
        new DOMMatrixReadOnly(style.transform).m42 < -1 &&
        style.filter.includes('brightness')
      );
    },
    frame,
  );
  // Its title slides in over the top of the frame (no native title=, R-57).
  await waitFor(
    page,
    ([s, name]) =>
      [...document.querySelectorAll(`${s} span`)].some(
        (e) => e.textContent === name && getComputedStyle(e).opacity === '1',
      ),
    [frame, LAMP] as const,
  );
});

test('a list row lights up and shows its quick actions', async () => {
  await leave();
  await chooseLayout('list');
  const row = `[data-view="list"] [data-item]`;
  await waitFor(page, (s) => document.querySelector(s) !== null, row);
  const before = await page.evaluate(
    (s) => getComputedStyle(document.querySelector(s)!).backgroundColor,
    row,
  );
  await hover(row);
  await waitFor(
    page,
    ([s, bg]) => {
      const el = document.querySelector<HTMLElement>(s);
      const bar = el?.querySelector('[data-card-bar]');
      return Boolean(
        el &&
        bar &&
        getComputedStyle(el).backgroundColor !== bg &&
        getComputedStyle(bar).opacity === '1',
      );
    },
    [row, before] as const,
  );
  await leave();
  await chooseLayout('grid');
});

test('with reduced motion nothing moves, and the bar still shows', async () => {
  // Home's layout is a synced preference (R-52): the new browser draws what the server holds, so
  // the Grid chosen last must be there before this one closes.
  await poll(
    async () => {
      const rows = await stack.select('user_settings', { user_id: `eq.${seeded.user.id}` });
      const prefs = (rows[0]?.web_prefs ?? {}) as Record<string, { layout?: string }>;
      return prefs['display.home']?.layout ?? null;
    },
    (layout) => layout === 'grid',
    30_000,
  );
  await web?.close();
  web = await startWeb({ prefs: { 'ui.prefersReducedMotion': 1 } });
  page = await web.open('#/all');
  await signIn(page, seeded.user);
  await synced(page);
  expect(await page.evaluate(() => matchMedia('(prefers-reduced-motion: reduce)').matches)).toBe(
    true,
  );
  await findCard(page, LAMP);
  const frame = frameOf(LAMP);
  await hover(frame);
  await waitFor(
    page,
    (s) => {
      const bar = document
        .querySelector(s)
        ?.closest('[data-item]')
        ?.querySelector('[data-card-bar]');
      return bar ? getComputedStyle(bar).opacity === '1' : false;
    },
    frame,
  );
  await new Promise((resolve) => setTimeout(resolve, 600));
  expect(await liftOf(frame)).toBe(0);
  const image = await page.evaluate((s) => {
    const img = document.querySelector(s)?.querySelector('.card-img');
    return img ? getComputedStyle(img).transform : 'none';
  }, frame);
  expect(image).toBe('none');
  // A catalog card's picture keeps still too.
  await findCard(page, CURTAIN);
  await hover(frameOf(CURTAIN));
  await new Promise((resolve) => setTimeout(resolve, 400));
  expect(await liftOf(`${cardOf(CURTAIN)} .catalog-lift`)).toBe(0);
});
