// e2e:web_title_style (styled collection titles, 2026-11-21, mockups E, F, G): on a collection
// page the "Aa" button after the title opens the title style editor; picking the Sunset look sets
// the title in Fraunces with a gradient, and the collection's Home card names it in the same face.
// The style is saved with the collection's page (block_props `title_style`), so a reload keeps
// it. Renaming through the title's textbox still works over the styled copy. With reduced motion
// the title shows its last frame at once (no intro), and at 390 px the editor is a bottom sheet
// with nothing scrolling sideways. WP-10.73 (the redesign): the looks are tiles named in their own
// look, the rest in tabs; a gradient spans the words, not the column; an edit keeps the look as
// "Edited" with a Revert; a size step makes the title larger and the icon stays on its first line.
import { TestStack } from '@saver/extension/sync/testing/stack';
import type { Page } from 'puppeteer-core';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { pageBlockId } from '../src/core/page/ids';
import { poll, signIn, startWeb, waitFor, type WebHarness } from './harness';
import { seedLibrary, type Seeded } from './seed';

const stack = new TestStack();
let seeded: Seeded;
let web: WebHarness | undefined;
let page: Page;

const TITLE = 'textarea[aria-label="Collection name"]';
const COPY = '[data-title-overlay]';

beforeAll(async () => {
  seeded = await seedLibrary(stack, 'web-title-style');
  web = await startWeb();
  page = await web.open(`#/c/${seeded.ids.trip}`);
  await page.setViewport({ width: 1280, height: 1000 });
  await signIn(page, seeded.user);
  await waitFor(page, (s) => document.querySelector(s) !== null, TITLE, 30_000);
});

afterAll(async () => {
  await web?.close();
  if (seeded) await stack.deleteUser(seeded.user.id).catch(() => undefined);
});

/** The styled copy's face, paint and intro state, or null while the title has no style. */
const copy = () =>
  page.evaluate((s) => {
    const el = document.querySelector<HTMLElement>(s);
    if (!el) return null;
    const css = getComputedStyle(el);
    return {
      text: el.textContent,
      font: css.fontFamily,
      gradient: css.backgroundImage,
      paint: el.dataset.paint ?? null,
      intro: el.dataset.introState ?? null,
      pieces: el.querySelectorAll('.ts-piece').length,
    };
  }, COPY);

const storedLook = async () =>
  (
    (await stack.select('page_blocks', { id: `eq.${pageBlockId(seeded.ids.trip)}` }))[0]
      ?.block_props as { title_style?: { look?: string } } | undefined
  )?.title_style?.look ?? null;

test('the Aa button opens the editor; a look restyles the title and its Home card', async () => {
  expect(await copy()).toBeNull();
  await page.hover('.ts-row');
  await page.click('[data-title-style-button]');
  await waitFor(page, () => document.querySelector('[data-title-style-panel]') !== null, undefined);
  expect(
    await page.evaluate(
      () => document.querySelectorAll('[data-title-style-panel] [data-look]').length,
    ),
  ).toBe(8);
  await page.click('[data-look="sunset"]');
  await waitFor(
    page,
    (s) => {
      const el = document.querySelector<HTMLElement>(s);
      if (!el) return false;
      const css = getComputedStyle(el);
      return css.fontFamily.includes('Fraunces') && css.backgroundImage.includes('gradient');
    },
    COPY,
  );
  const shown = await copy();
  expect(shown?.paint).toBe('gradient');
  expect(shown?.text).toBe('Lisbon trip');
  // The gradient runs across the words: the copy is no wider than its text.
  const spread = await page.evaluate((s) => {
    const el = document.querySelector<HTMLElement>(s)!;
    const r = document.createRange();
    r.selectNodeContents(el);
    return el.getBoundingClientRect().width - r.getBoundingClientRect().width;
  }, COPY);
  expect(spread).toBeLessThan(8);
  // The face is loaded (self-hosted), not just named.
  await waitFor(page, () => document.fonts.check('800 48px "Fraunces Variable"'), undefined);
  await poll(storedLook, (look) => look === 'sunset', 20_000);
  await page.keyboard.press('Escape');

  // Home: the collection's card names it in the same face.
  await page.evaluate(() => {
    location.hash = '#/';
  });
  const card = `[data-collection-card="${seeded.ids.trip}"] [data-title-styled]`;
  await waitFor(page, (s) => document.querySelector(s) !== null, card);
  const cardFont = await page.evaluate(
    (s) => getComputedStyle(document.querySelector(s)!).fontFamily,
    card,
  );
  expect(cardFont).toContain('Fraunces');
  // The prints on a theme card still end above its name.
  const overlap = await page.evaluate(() =>
    Math.max(
      -Infinity,
      ...[...document.querySelectorAll('.home-card.is-theme')].flatMap((c) => {
        const foot = c.querySelector('.home-card-foot')!.getBoundingClientRect();
        return [...c.querySelectorAll('.home-card-print')].map(
          (p) => p.getBoundingClientRect().bottom - foot.top,
        );
      }),
    ),
  );
  expect(overlap).toBeLessThanOrEqual(0.5);
});

test('a reload keeps the style', async () => {
  await page.evaluate((id) => {
    location.hash = `#/c/${id}`;
  }, seeded.ids.trip);
  await page.reload();
  await waitFor(
    page,
    (s) => {
      const el = document.querySelector<HTMLElement>(s);
      return el !== null && getComputedStyle(el).fontFamily.includes('Fraunces');
    },
    COPY,
    30_000,
  );
  expect((await copy())?.paint).toBe('gradient');
});

const storedStyle = async () =>
  (
    (await stack.select('page_blocks', { id: `eq.${pageBlockId(seeded.ids.trip)}` }))[0]
      ?.block_props as { title_style?: Record<string, unknown> } | undefined
  )?.title_style ?? null;

test('an edit keeps the look as Edited, Revert puts it back, XL makes the title larger', async () => {
  const size = () =>
    page.evaluate(() =>
      parseFloat(getComputedStyle(document.querySelector('.ts-overlay')!).fontSize),
    );
  const before = await size();
  await page.hover('.ts-row');
  await page.click('[data-title-style-button]');
  await waitFor(page, () => document.querySelector('[data-title-style-panel]') !== null, undefined);
  await page.click('[data-title-style-panel] [data-tab="type"]');
  await page.click('[data-font-row="gloock"]');
  await waitFor(
    page,
    () => document.querySelector('[data-title-style-edited]') !== null,
    undefined,
  );
  await poll(storedStyle, (s) => s?.look === 'sunset' && s?.edited === true, 20_000);
  await page.click('[data-title-style-revert]');
  await poll(
    storedStyle,
    (s) => s?.look === 'sunset' && !s?.edited && s?.font === 'fraunces',
    20_000,
  );
  await page.click('[data-title-style-panel] [data-value="xl"]');
  await poll(storedStyle, (s) => s?.size === 'xl' && s?.look === 'sunset', 20_000);
  expect(await size()).toBeGreaterThan(before + 8);
  // The icon sits on the title's first line, whatever its size.
  const offset = await page.evaluate(() => {
    const icon = document.querySelector('[data-identity-mark]')!.getBoundingClientRect();
    const title = document.querySelector('.ts-overlay')!.getBoundingClientRect();
    const line =
      parseFloat(getComputedStyle(document.querySelector('.ts-overlay')!).fontSize) * 1.08;
    return Math.abs(icon.top + icon.height / 2 - (title.top + line / 2));
  });
  expect(offset).toBeLessThan(4);
  await page.keyboard.press('Escape');
});

test('renaming through the textbox still works over the styled copy', async () => {
  await page.evaluate((s) => {
    const el = document.querySelector<HTMLTextAreaElement>(s)!;
    el.focus();
    el.select();
  }, TITLE);
  // While edited, the copy hides and the textbox shows its text.
  expect(
    await page.evaluate((s) => getComputedStyle(document.querySelector(s)!).visibility, COPY),
  ).toBe('hidden');
  await page.keyboard.type('Lisbon and Porto');
  await page.keyboard.press('Enter');
  await waitFor(page, (s) => document.querySelector(s)?.textContent === 'Lisbon and Porto', COPY);
  await poll(
    async () =>
      (await stack.select('collections', { id: `eq.${seeded.ids.trip}` }))[0]?.name ?? null,
    (name) => name === 'Lisbon and Porto',
    20_000,
  );
  expect(
    await page.evaluate((s) => getComputedStyle(document.querySelector(s)!).visibility, COPY),
  ).toBe('visible');
});

test('with reduced motion the title shows its last frame at once', async () => {
  await web?.close();
  web = await startWeb({ prefs: { 'ui.prefersReducedMotion': 1 } });
  page = await web.open(`#/c/${seeded.ids.trip}`);
  await page.setViewport({ width: 1280, height: 1000 });
  await signIn(page, seeded.user);
  expect(await page.evaluate(() => matchMedia('(prefers-reduced-motion: reduce)').matches)).toBe(
    true,
  );
  await waitFor(page, (s) => document.querySelector(s) !== null, COPY, 30_000);
  // The first frame the copy is drawn in is its last: no pieces, no filter, nothing playing.
  const first = await copy();
  expect(first?.intro).toBe('done');
  expect(first?.pieces).toBe(0);
  expect(first?.text).toBe('Lisbon and Porto');
  await new Promise((resolve) => setTimeout(resolve, 400));
  expect((await copy())?.intro).toBe('done');
});

test('at 390 px the editor is a bottom sheet and nothing scrolls sideways', async () => {
  await page.setViewport({ width: 390, height: 844 });
  await page.click('[data-title-style-button]');
  await waitFor(page, () => document.querySelector('.ts-sheet') !== null, undefined);
  const wide = await page.evaluate(() => ({
    page: document.documentElement.scrollWidth,
    sheet: document.querySelector('.ts-sheet')!.getBoundingClientRect().width,
  }));
  expect(wide.page).toBeLessThanOrEqual(390);
  expect(wide.sheet).toBeLessThanOrEqual(390);
  await page.keyboard.press('Escape');
});
