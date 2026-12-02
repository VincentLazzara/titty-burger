// e2e:web_smart_spaces (WP-10.55; the user, 2026-11-13: "smart spaces (rule-based auto-sorting
// collections, sentence to rule via the model)", "add settings panel in app to turn any of these off
// at any time"). A collection is made smart by hand from its sidebar menu: Kind is Article. Its page
// then shows the articles beside the items added by hand, its sidebar entry says it is smart and
// counts them, the rule reaches the server, and no membership row is written. With the smart_spaces
// switch off the sentence is gone but the rule still works and still opens. Remove rule makes it an
// ordinary collection again with its hand-added items.
import { uuid7 } from '@saver/extension/sync/hlc';
import { TestStack } from '@saver/extension/sync/testing/stack';
import type { Page } from 'puppeteer-core';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { click, poll, signIn, startWeb, waitFor, type WebHarness } from './harness';
import { seedLibrary, type Seeded } from './seed';

const stack = new TestStack();
let seeded: Seeded;
let web: WebHarness | undefined;
let page: Page;

const SECOND = 'Notes on north light';
const TRIP_OWN = ['Azulejo tiles, Alfama', 'Tram 28 at dusk', 'Lisbon tram map'];
const ARTICLES = ['How to light a small room', SECOND];

beforeAll(async () => {
  seeded = await seedLibrary(stack, 'web-smart-spaces');
  await seeded.account.write('items', uuid7(), {
    type: 'article',
    title: SECOND,
    source_url: 'https://interiors.example.org/north',
    source_domain: 'interiors.example.org',
    preview_checked_at: new Date().toISOString(),
  });
  await seeded.account.sync();
  web = await startWeb();
  page = await web.open(`#/c/${seeded.ids.trip}`);
  await page.setViewport({ width: 1280, height: 1000 });
  await signIn(page, seeded.user);
  await waitFor(page, () => document.querySelector('[data-page]') !== null, undefined, 30_000);
});

afterAll(async () => {
  await web?.close();
  if (seeded) await stack.deleteUser(seeded.user.id).catch(() => undefined);
});

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** The titles of the cards on the collection page. */
const pageTitles = () =>
  page.evaluate(() =>
    [...document.querySelectorAll('[data-page] [data-cell] [data-item]')]
      .map((e) => e.getAttribute('aria-label') ?? '')
      .sort(),
  );

/** The trip's sidebar entry: its count and whether it carries the smart mark. */
const tripEntry = () =>
  page.evaluate(() => {
    const li = [...document.querySelectorAll('[data-place="collection"]')].find((e) =>
      e.querySelector('a')?.textContent?.includes('Lisbon trip'),
    );
    return {
      count: li?.querySelector('.sb-count')?.textContent ?? null,
      smart: li?.querySelector('[data-smart-mark]') !== null && li !== undefined,
    };
  });

/** The trip's row as the server holds it. */
const serverRule = async () => {
  const rows = (await stack.request(
    'GET',
    `/rest/v1/collections?id=eq.${seeded.ids.trip}&select=rule`,
    { key: stack.serviceKey, token: stack.serviceKey },
  )) as { rule: unknown }[];
  return rows[0]?.rule ?? null;
};

async function openTripMenu() {
  await page.evaluate(() => {
    const li = [...document.querySelectorAll('[data-place="collection"]')].find((e) =>
      e.querySelector('a')?.textContent?.includes('Lisbon trip'),
    )!;
    li.querySelector('.sb-menu button')!.setAttribute('data-e2e-menu', '');
    li.scrollIntoView({ block: 'center' });
  });
  await page.hover('[data-e2e-menu]');
  await pause(150);
  await page.click('[data-e2e-menu]');
  await waitFor(page, () => document.querySelector('[role="menu"]') !== null, undefined);
}

test('a collection made smart by hand fills with what its rule matches', async () => {
  await poll(pageTitles, (t) => t.length === 3);
  expect(await pageTitles()).toEqual([...TRIP_OWN].sort());
  expect(await tripEntry()).toEqual({ count: '3', smart: false });

  await openTripMenu();
  await click(page, 'Make smart…', '[role="menuitem"]');
  await waitFor(page, () => document.querySelector('[data-smart-dialog]') !== null, undefined);
  await page.click('[data-smart-add="kind"]');
  await page.click('[data-smart-condition="kind"] [data-smart-value="article"]');
  await waitFor(
    page,
    () =>
      /2 items match now/.test(document.querySelector('[data-smart-preview]')?.textContent ?? ''),
    undefined,
  );
  await page.click('[data-smart-save]');
  await waitFor(page, () => document.querySelector('[data-smart-dialog]') === null, undefined);

  const filled = await poll(pageTitles, (t) => t.length === 5);
  expect(filled).toEqual([...TRIP_OWN, ...ARTICLES].sort());
  expect(await poll(tripEntry, (e) => e.count === '5')).toEqual({ count: '5', smart: true });
  expect(await page.evaluate(() => document.querySelector('[data-smart-page]') !== null)).toBe(
    true,
  );
  // The page's Smart pill says the rule in the editor's words, and the two articles the rule
  // brought in (beside the three added by hand) say Auto (the design review, SR 31, 32).
  expect(
    await page.evaluate(() => document.querySelector('[data-smart-summary]')?.textContent),
  ).toBe('Article');
  const autos = () => page.evaluate(() => document.querySelectorAll('[data-mark="auto"]').length);
  expect(await poll(autos, (n) => n === 2)).toBe(2);

  const rule = { v: 1, match: 'all', when: [{ field: 'kind', in: ['article'] }] };
  expect(await poll(serverRule, (r) => r !== null, 30_000)).toEqual(rule);
  // Matches are not memberships: the server still has the trip's three rows only.
  const members = (await stack.request(
    'GET',
    `/rest/v1/item_collections?collection_id=eq.${seeded.ids.trip}&deleted_at=is.null&select=item_id`,
    { key: stack.serviceKey, token: stack.serviceKey },
  )) as unknown[];
  expect(members).toHaveLength(3);
});

test('with the smart_spaces switch off the rule still works and is edited by hand', async () => {
  await seeded.account.write('user_settings', seeded.user.id, {
    ai_features: { smart_spaces: false },
  });
  await seeded.account.sync();
  await page.reload();
  await waitFor(page, () => document.querySelector('[data-page]') !== null, undefined, 30_000);
  expect(await poll(pageTitles, (t) => t.length === 5)).toHaveLength(5);
  await page.click('[data-smart-page]');
  await waitFor(page, () => document.querySelector('[data-smart-dialog]') !== null, undefined);
  expect(await page.evaluate(() => document.querySelector('[data-smart-sentence]'))).toBeNull();
  expect(
    await page.evaluate(
      () =>
        document.querySelector('[data-smart-condition="kind"] [aria-pressed="true"]')?.textContent,
    ),
  ).toBe('Article');
  await page.keyboard.press('Escape');
  await waitFor(page, () => document.querySelector('[data-smart-dialog]') === null, undefined);
});

test('Remove rule makes it an ordinary collection with its own items', async () => {
  await openTripMenu();
  await click(page, 'Remove rule', '[role="menuitem"]');
  expect(await poll(pageTitles, (t) => t.length === 3)).toEqual([...TRIP_OWN].sort());
  expect(await poll(tripEntry, (e) => !e.smart)).toEqual({ count: '3', smart: false });
  expect(await poll(serverRule, (r) => r === null, 30_000)).toBeNull();
});
