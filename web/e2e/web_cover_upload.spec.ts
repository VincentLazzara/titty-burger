// e2e:web_cover_upload (WP-10.35, ADR-0018 §7, feedback N1): a picture from this device becomes a
// collection page's cover without becoming an item. Customize › Cover › Upload takes a PNG for
// Home's page; the band shows it; the server holds a collection_media row (uploaded) that the page
// block's cover_media names, no new item and no asset; a second browser (a simulated web device)
// pulls the row and the cover.
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { SimDevice } from '@saver/extension/sync/testing/runner';
import { TestStack } from '@saver/extension/sync/testing/stack';
import type { Page } from 'puppeteer-core';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { pageBlockId } from '../src/core/page/ids';
import { click, poll, signIn, startWeb, waitFor, type WebHarness } from './harness';
import { seedLibrary, type Seeded } from './seed';

const stack = new TestStack();
let seeded: Seeded;
let web: WebHarness | undefined;
let page: Page;

/** A 1 x 1 PNG. */
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

beforeAll(async () => {
  seeded = await seedLibrary(stack, 'web-cover-upload');
  web = await startWeb();
  page = await web.open('#/all');
  await signIn(page, seeded.user);
});

afterAll(async () => {
  await web?.close();
  if (seeded) await stack.deleteUser(seeded.user.id).catch(() => undefined);
});

test('an uploaded cover is a collection_media row, not an item, and reaches a second browser', async () => {
  const items = async () =>
    (await stack.select('items', { user_id: `eq.${seeded.user.id}` })).length;
  const before = await items();
  const file = join(mkdtempSync(join(tmpdir(), 'saver-cover-')), 'kitchen.png');
  writeFileSync(file, PNG);

  await page.evaluate((id) => (location.hash = `#/c/${id}`), seeded.ids.home);
  await waitFor(page, () => document.querySelector('[data-page]') !== null, undefined, 30_000);
  await click(page, 'Customize');
  await waitFor(page, () => document.querySelector('[data-style-panel]') !== null, undefined);
  await click(page, 'Cover image: None', '[data-style-panel] button');
  await click(page, 'Upload');
  await waitFor(
    page,
    () => document.querySelector('[data-cover-upload] input') !== null,
    undefined,
  );
  const input = await page.$('[data-cover-upload] input[type="file"]');
  await input!.uploadFile(file);
  await waitFor(
    page,
    () => document.querySelector('img[data-collection-cover]') !== null,
    undefined,
    30_000,
  );

  // The server: an uploaded row, named by the page block; no item and no asset.
  const media = async () => stack.select('collection_media', { user_id: `eq.${seeded.user.id}` });
  const rows = await poll(media, (r) => r.length === 1 && r[0].state === 'uploaded', 30_000);
  expect(rows[0]).toMatchObject({
    collection_id: seeded.ids.home,
    role: 'cover',
    mime: 'image/png',
  });
  const props = async () =>
    ((await stack.select('page_blocks', { id: `eq.${pageBlockId(seeded.ids.home)}` }))[0]
      ?.block_props ?? {}) as Record<string, unknown>;
  await poll(props, (p) => p.cover_media === rows[0].id, 30_000);
  expect(await props()).not.toHaveProperty('cover');
  expect(await items()).toBe(before);
  expect(await stack.select('assets', { sha256: `eq.${rows[0].sha256}` })).toEqual([]);

  // A second browser pulls the row and the page's cover.
  const other = new SimDevice(stack, 'Other browser', 'web');
  const account = await other.install.signInWithPassword(seeded.user.email, seeded.user.password);
  await account.sync();
  expect(await account.store.row('collection_media', rows[0].id as string)).toMatchObject({
    state: 'uploaded',
    sha256: rows[0].sha256,
  });
  const block = await account.store.row('page_blocks', pageBlockId(seeded.ids.home));
  expect(block?.block_props).toMatchObject({ cover_media: rows[0].id });
});
