// e2e:link_preview (WP-10.12, LIB-15, CAP-03; ADR-0013 §2): website previews on the local stack.
// - Page "Save for later" on a fixture page with Open Graph tags, icons and a theme color: the
//   server's bookmark has the description, site name, theme color and preview_checked_at, and
//   three uploaded assets: the page screenshot (the cover), the preview image and the icon.
// - With "Take a screenshot when I save a page" off, the popup bookmark has the fields, the
//   preview image as its cover and the icon, and no screenshot.
import type { Page } from 'puppeteer-core';
import { afterAll, afterEach, beforeAll, expect, test } from 'vitest';
import { TestStack, type ScenarioUser } from '../src/sync/testing/stack';
import { extensionLog, poll, settledHud, signIn } from './acquire_helpers';
import { clickContextMenuItem, grantOrigins } from './context_menu';
import { startHarness, waitFor, type Harness } from './harness';

type Row = Record<string, unknown>;

const stack = new TestStack();
let user: ScenarioUser;
let harness: Harness;
let options: Page;
let failed = false;

beforeAll(async () => {
  user = await stack.createUser('link-preview');
  harness = await startHarness();
  options = await signIn(harness, user.email, user.password);
});

afterEach((context) => {
  if (context.task.result?.state === 'fail') failed = true;
});

afterAll(async () => {
  if (failed && harness) console.log(await extensionLog(harness).catch(String));
  await harness?.close();
  if (user) await stack.deleteUser(user.id).catch(() => undefined);
});

const select = (table: string, filter: Record<string, string>) =>
  stack.select(table, { user_id: `eq.${user.id}`, ...filter }) as Promise<Row[]>;

const bookmarkAt = (url: string) =>
  poll(
    () => select('items', { type: 'eq.bookmark', source_url: `eq.${url}` }),
    (rows) => rows.length === 1,
  ).then((rows) => rows[0]);

/** The item's live assets once every role in `roles` is uploaded. */
const uploadedAssets = (itemId: string, roles: string[]) =>
  poll(
    () => select('assets', { item_id: `eq.${itemId}` }),
    (rows) =>
      roles.every((role) =>
        rows.some((a) => a.role === role && a.state === 'uploaded' && a.deleted_at === null),
      ),
    60_000,
  );

const PAGE_FIELDS = {
  source_description: 'Hard wax oil or Danish oil? A side-by-side test on two walnut tops.',
  source_site_name: 'Field Notes',
  source_theme_color: '#1f6f5c',
  preview_checked_at: expect.any(String),
};

test('Save for later stores the head fields, the screenshot as the cover, the preview image and the icon', async () => {
  const page = await harness.browser.newPage();
  const url = harness.fixtureUrl('preview/page.html');
  await page.goto(url);
  await clickContextMenuItem(harness.browser, page, harness.extensionId, 'save-for-later', {
    x: 200,
    y: 200,
  });
  expect(await settledHud(page)).toMatchObject({ phase: 'saved', title: 'Saved for later' });

  const item = await bookmarkAt(url);
  expect(item).toMatchObject({
    type: 'bookmark',
    title: 'Oiling a walnut table | Field Notes',
    ...PAGE_FIELDS,
  });
  const assets = await uploadedAssets(item.id as string, ['screenshot', 'preview', 'icon']);
  const live = assets.filter((a) => a.deleted_at === null);
  const role = (r: string) => live.filter((a) => a.role === r);
  expect(role('screenshot')).toEqual([
    expect.objectContaining({ acquisition: 'screenshot', mime: 'image/jpeg', bucket: 'originals' }),
  ]);
  expect(Number(role('screenshot')[0].width)).toBeLessThanOrEqual(1600);
  expect(role('preview')).toEqual([
    expect.objectContaining({
      source_image_url: harness.fixtureUrl('preview/og.png'),
      width: 1200,
      height: 630,
      bucket: 'derived',
    }),
  ]);
  expect(role('icon')).toEqual([
    expect.objectContaining({
      source_image_url: harness.fixtureUrl('preview/touch-icon.png'),
      width: 180,
      bucket: 'derived',
    }),
  ]);
  // One thumbnail: the cover's.
  expect(role('thumbnail')).toHaveLength(1);
  const [row] = await select('items', { id: `eq.${item.id as string}` });
  expect(row.cover_asset_id).toBe(role('screenshot')[0].id);
  await page.close();
});

test('with the screenshot option off, the popup bookmark gets the fields, the preview as its cover and the icon', async () => {
  await waitFor(options, () => document.querySelector('#page-screenshots') !== null, undefined);
  await options.evaluate(() => {
    const box = document.querySelector<HTMLInputElement>('#page-screenshots')!;
    if (box.checked) box.click();
  });
  await poll(
    () =>
      options.evaluate(
        async () => (await browser.storage.local.get('pageScreenshots')).pageScreenshots,
      ),
    (value) => value === false,
  );

  const url = harness.fixtureUrl('preview/popup.html');
  const web = await harness.browser.newPage();
  await web.goto(url);
  // The popup opens in a tab (?tab=<id>) and reads the page tab with the access a toolbar click
  // would give.
  await grantOrigins(harness.browser, harness.extensionId, ['http://127.0.0.1/*']);
  const tabId = await options.evaluate(async (target) => {
    const tab = (await browser.tabs.query({})).find((t) => t.url === target);
    return tab!.id;
  }, url);
  const popup = await harness.openExtensionPage(`popup/popup.html?tab=${tabId}`);
  await waitFor(
    popup,
    () => document.querySelector('#bookmark-status')?.textContent === 'Saved to Inbox',
    undefined,
  );

  const item = await bookmarkAt(url);
  expect(item).toMatchObject({ title: 'Waxing a walnut table | Field Notes', ...PAGE_FIELDS });
  const assets = await uploadedAssets(item.id as string, ['preview', 'icon']);
  expect(assets.filter((a) => a.role === 'screenshot')).toEqual([]);
  const [row] = await select('items', { id: `eq.${item.id as string}` });
  expect(row.cover_asset_id).toBe(assets.find((a) => a.role === 'preview')!.id);

  await options.evaluate(() =>
    document.querySelector<HTMLInputElement>('#page-screenshots')!.click(),
  );
  await popup.close();
  await web.close();
});
