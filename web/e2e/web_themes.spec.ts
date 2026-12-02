// e2e:web_themes (WP-10.27, R-42 to R-50, TEST-43): a collection's look in Customize: a live
// gradient, a texture, polaroid images and glass captions. They are the collection's own page
// block (they sync) and survive a reload. The page draws the shader on a canvas, or its CSS
// gradient where the test Firefox has no WebGL2; with reduced motion the canvas is still. The
// collection's Home card and its selected sidebar row carry the same look.
import { TestStack } from '@saver/extension/sync/testing/stack';
import type { Page } from 'puppeteer-core';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { pageBlockId } from '../src/core/page/ids';
import { click, poll, signIn, startWeb, waitFor, type WebHarness } from './harness';
import { seedLibrary, type Seeded } from './seed';

const stack = new TestStack();
let seeded: Seeded;
let web: WebHarness | null = null;
let page: Page;

beforeAll(async () => {
  seeded = await seedLibrary(stack, 'web-themes');
});

afterAll(async () => {
  await web?.close();
  if (seeded) await stack.deleteUser(seeded.user.id).catch(() => undefined);
});

async function open(prefs?: Record<string, unknown>) {
  await web?.close();
  web = await startWeb(prefs ? { prefs } : {});
  page = await web.open('#/');
  await signIn(page, seeded.user);
}

async function openTrip() {
  await page.evaluate((id) => (location.hash = `#/c/${id}`), seeded.ids.trip);
  await waitFor(page, () => document.querySelector('[data-page]') !== null, undefined, 30_000);
}

/** What the page's backdrop shows: its shader's mode and whether a canvas is drawn. */
const backdrop = () =>
  page.evaluate(() => {
    const root = document.querySelector<HTMLElement>('.page-backdrop');
    const shader = root?.querySelector<HTMLElement>('[data-shader]');
    return {
      live: root?.hasAttribute('data-live') ?? false,
      texture: root?.dataset.texture ?? null,
      mode: shader?.dataset.shader ?? null,
      preset: shader?.dataset.preset ?? null,
      canvas: !!shader?.querySelector('canvas'),
      still: shader?.hasAttribute('data-still') ?? false,
      css: shader ? getComputedStyle(shader).backgroundImage : '',
    };
  });

/** Live where WebGL2 is, the CSS gradient where it is not: never blank. */
async function expectDrawn() {
  await waitFor(
    page,
    () => {
      const s = document.querySelector<HTMLElement>('.page-backdrop [data-shader]');
      if (!s) return false;
      if (s.dataset.shader === 'css')
        return getComputedStyle(s).backgroundImage.includes('gradient');
      return s.dataset.shader === 'live' && s.querySelector('canvas') !== null;
    },
    undefined,
    30_000,
  );
  return backdrop();
}

test('a live gradient, a texture, polaroid images and glass captions are kept', async () => {
  await open();
  await openTrip();
  await click(page, 'Customize');
  await waitFor(page, () => document.querySelector('[data-style-panel]') !== null, undefined);

  // Background: Gradient, Aurora, then Live.
  await click(page, 'Backdrop: No backdrop', '[data-style-panel] button');
  await click(page, 'Gradient', '[role="radio"]');
  await page.click('[data-backdrop-choice="aurora"]');
  await waitFor(
    page,
    () => document.querySelector('.page-backdrop[data-backdrop="gradient"]') !== null,
    undefined,
  );
  await page.keyboard.press('Escape');
  await click(page, 'Live', '[data-style-panel] [role="switch"]');
  await waitFor(
    page,
    () => document.querySelector('.page-backdrop[data-live]') !== null,
    undefined,
  );

  // Texture, faces, captions.
  await page.click('[data-texture-choice="grain"]');
  await page.click('[data-face-kind="image"] [data-face="polaroid"]');
  await page.click('[data-caption-choice="glass"]');
  await waitFor(
    page,
    () => document.querySelector('.page-backdrop[data-texture="grain"]') !== null,
    undefined,
  );

  const drawn = await expectDrawn();
  expect(drawn).toMatchObject({ live: true, texture: 'grain', preset: 'aurora' });

  // The collection's own page block has them, so they sync.
  const pageId = pageBlockId(seeded.ids.trip);
  const props = async () => {
    const rows = await stack.select('page_blocks', { id: `eq.${pageId}` });
    return (rows[0]?.block_props ?? {}) as Record<string, unknown>;
  };
  await poll(
    props,
    (p) =>
      (p.backdrop as { live?: boolean } | undefined)?.live === true &&
      p.texture === 'grain' &&
      (p.card_faces as Record<string, string> | undefined)?.image === 'polaroid' &&
      p.caption_style === 'glass',
    30_000,
  );
  expect(await props()).toMatchObject({
    backdrop: { kind: 'gradient', value: 'aurora', live: true },
    texture: 'grain',
    card_faces: { image: 'polaroid' },
    caption_style: 'glass',
  });

  // A reload keeps them.
  await page.reload();
  await waitFor(page, () => document.querySelector('[data-page]') !== null, undefined, 30_000);
  const again = await expectDrawn();
  expect(again).toMatchObject({ live: true, texture: 'grain', preset: 'aurora', mode: drawn.mode });
  await click(page, 'Customize');
  await waitFor(
    page,
    () =>
      document
        .querySelector('[data-face-kind="image"] [data-face="polaroid"]')
        ?.getAttribute('aria-checked') === 'true' &&
      document.querySelector('[data-caption-choice="glass"]')?.getAttribute('aria-checked') ===
        'true',
    undefined,
  );

  // The selected sidebar row carries the look (a still frame, never a live canvas).
  await waitFor(
    page,
    (id) => {
      const row = document.querySelector(`a[href="#/c/${id}"][aria-current="page"]`);
      const surface = row?.querySelector<HTMLElement>('.theme-surface[data-variant="row"]');
      const shader = surface?.querySelector<HTMLElement>('[data-shader]');
      return !!shader && shader.dataset.preset === 'aurora' && shader.dataset.shader !== 'live';
    },
    seeded.ids.trip,
    30_000,
  );

  // Home's card for the collection carries it too.
  await page.evaluate(() => (location.hash = '#/'));
  await waitFor(
    page,
    (id) =>
      document
        .querySelector(
          `[data-collection-card="${id}"] .theme-surface[data-variant="card"] [data-shader]`,
        )
        ?.getAttribute('data-preset') === 'aurora',
    seeded.ids.trip,
    30_000,
  );
});

test('with reduced motion the live backdrop is one still frame', async () => {
  await open({ 'ui.prefersReducedMotion': 1 });
  await openTrip();
  const drawn = await expectDrawn();
  expect(drawn.live).toBe(true);
  if (drawn.mode === 'live') {
    expect(drawn.still).toBe(true);
    // A still frame: the canvas does not change between two looks a second apart.
    const frame = () =>
      page.evaluate(
        () =>
          document.querySelector<HTMLCanvasElement>('.page-backdrop canvas')?.toDataURL().length,
      );
    const first = await frame();
    await new Promise((r) => setTimeout(r, 1000));
    expect(await frame()).toBe(first);
  } else {
    expect(drawn.mode).toBe('css');
  }
});
