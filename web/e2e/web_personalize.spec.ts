// e2e:web_personalize (WP-10.7; WP-10.15, ADR-0013 §3; WP-10.23, WP-10.28, R-52): a palette and the
// library's layout (the Display panel's List tile) survive a reload and follow the user through
// user_settings.web_prefs. A collection is a page now: its
// style is picked in the inspector's Style panel (a preset, a cover from its images, a card
// style), survives a reload, and is the collection's own page block, so it syncs.
import { TestStack } from '@saver/extension/sync/testing/stack';
import type { Page } from 'puppeteer-core';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { pageBlockId } from '../src/core/page/ids';
import { accountMenu, click, poll, signIn, startWeb, waitFor, type WebHarness } from './harness';
import { seedLibrary, type Seeded } from './seed';

const stack = new TestStack();
let seeded: Seeded;
let web: WebHarness;
let page: Page;

beforeAll(async () => {
  seeded = await seedLibrary(stack, 'web-personalize');
  web = await startWeb();
  page = await web.open('#/all');
  await signIn(page, seeded.user);
});

afterAll(async () => {
  await web?.close();
  if (seeded) await stack.deleteUser(seeded.user.id).catch(() => undefined);
});

const TRAM = 'Tram 28 at dusk';

/** The collection page's own look, as the page shows it. */
const look = () =>
  page.evaluate(() => {
    const doc = document.querySelector<HTMLElement>('.page-doc[data-page]');
    return {
      colors: doc?.dataset.colors ?? null,
      cards: doc?.dataset.cards ?? null,
      cover: document.querySelector('img[data-collection-cover]') !== null,
    };
  });

test('keeps a palette, the library view and a collection page’s style across a reload', async () => {
  await accountMenu(page, 'Settings');
  await click(page, 'Darkroom');
  await waitFor(page, () => document.documentElement.dataset.preset === 'darkroom', undefined);
  await page.keyboard.press('Escape');

  // The library's layout: the Display panel's List tile.
  await click(page, 'Layout', '[data-display-bar] button');
  await click(page, 'List', '[data-display-panel] [data-layout-tile]');
  await waitFor(page, () => document.querySelector('[data-view="list"]') !== null, undefined);
  await page.keyboard.press('Escape');

  // The collection opens as its page; its style is in the inspector's Style panel.
  await page.evaluate((id) => (location.hash = `#/c/${id}`), seeded.ids.trip);
  await waitFor(page, () => document.querySelector('[data-page]') !== null, undefined, 30_000);
  await click(page, 'Customize');
  await waitFor(page, () => document.querySelector('[data-style-panel]') !== null, undefined);
  await click(page, 'Paper', '[data-inspector] button');
  await waitFor(page, () => document.querySelector('.page-doc[data-colors]') !== null, undefined);
  // A cover from the collection's own images.
  await click(page, 'Cover image: None', '[data-style-panel] button');
  await click(page, TRAM, '[data-image-choice]');
  await waitFor(
    page,
    () => document.querySelector('img[data-collection-cover]') !== null,
    undefined,
  );
  await click(page, 'Polaroid', '[data-style-panel] button');
  await waitFor(
    page,
    () => document.querySelector('.page-doc[data-cards="polaroid"]') !== null,
    undefined,
  );
  const picked = await look();
  expect(picked.colors).not.toBeNull();
  expect(picked).toMatchObject({ cards: 'polaroid', cover: true });

  // The page's style is the collection's own: the server has it once the browser pushes.
  const pageId = pageBlockId(seeded.ids.trip);
  const props = async () => {
    const rows = await stack.select('page_blocks', { id: `eq.${pageId}` });
    return (rows[0]?.block_props ?? {}) as Record<string, unknown>;
  };
  await poll(props, (p) => p.cover === seeded.ids.tram && p.card_style === 'polaroid', 30_000);
  expect(await props()).toMatchObject({
    preset: 'paper',
    cover: seeded.ids.tram,
    card_style: 'polaroid',
  });

  await page.reload();
  // The reloaded page takes the library back from the page it replaced.
  await waitFor(
    page,
    () => document.querySelector('.page-doc[data-cards="polaroid"]') !== null,
    undefined,
    30_000,
  );
  await waitFor(
    page,
    () => document.querySelector('img[data-collection-cover]') !== null,
    undefined,
  );
  expect(await look()).toEqual(picked);
  expect(await page.evaluate(() => document.documentElement.dataset.preset)).toBe('darkroom');
  await page.evaluate(() => (location.hash = '#/all'));
  await waitFor(page, () => document.querySelector('[data-view="list"]') !== null, undefined);

  // The palette and the view's layout are synced preferences (R-52): the server has them.
  const webPrefs = async () => {
    const rows = await stack
      .select('user_settings', { user_id: `eq.${seeded.user.id}` })
      .catch(() => []);
    return ((rows[0] as { web_prefs?: Record<string, unknown> } | undefined)?.web_prefs ??
      {}) as Record<string, unknown>;
  };
  const synced = await poll(
    webPrefs,
    (p) => p.preset === 'darkroom' && JSON.stringify(p).includes('"layout":"list"'),
    30_000,
  );
  expect(synced.preset).toBe('darkroom');
});
