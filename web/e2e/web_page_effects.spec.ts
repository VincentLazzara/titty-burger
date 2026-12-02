// e2e:web_page_effects (WP-10.65, ADR-0021 §4): effects on a collection page's header and
// background, saved as new images. Home's page gets an uploaded header; Customize › Cover ›
// Effect › Halftone › "Save header" bakes a new header in the effects worker, a new
// collection_media row the page's cover_media names with its provenance (cover_fx), and the
// uploaded header's row stays. Customize › Backdrop › Image › the lamp › Dither › "Save
// background" bakes a background, a collection_media row a `media` backdrop names, faded 62% into
// the page colour. After a reload both show again from the server's rows, and the old header row
// is still there.
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { TestStack } from '@saver/extension/sync/testing/stack';
import type { Page } from 'puppeteer-core';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { pageBlockId } from '../src/core/page/ids';
import { click, poll, press, signIn, startWeb, waitFor, type WebHarness } from './harness';
import { seedLibrary, type Seeded } from './seed';

const stack = new TestStack();
let seeded: Seeded;
let web: WebHarness | undefined;
let page: Page;

/** A 4 x 4 PNG, so an effect has pixels to draw. */
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAIAAAAmkwkpAAAAKUlEQVR4nA3HMQEAAAzCMIRVGGdFIXDLlyQSGxcTBIvjU6mt62cyOzcPp2MTQTYdST8AAAAASUVORK5CYII=',
  'base64',
);

beforeAll(async () => {
  seeded = await seedLibrary(stack, 'web-page-effects');
  web = await startWeb();
  page = await web.open('#/all');
  await signIn(page, seeded.user);
});

afterAll(async () => {
  await web?.close();
  if (seeded) await stack.deleteUser(seeded.user.id).catch(() => undefined);
});

const media = () => stack.select('collection_media', { user_id: `eq.${seeded.user.id}` });
const props = async () =>
  ((await stack.select('page_blocks', { id: `eq.${pageBlockId(seeded.ids.home)}` }))[0]
    ?.block_props ?? {}) as Record<string, unknown>;

async function openHome() {
  await page.evaluate((id) => (location.hash = `#/c/${id}`), seeded.ids.home);
  await waitFor(page, () => document.querySelector('[data-page]') !== null, undefined, 30_000);
}

async function customize() {
  if (await page.$('[data-style-panel]')) return;
  await click(page, 'Customize');
  await waitFor(page, () => document.querySelector('[data-style-panel]') !== null, undefined);
}

/**
 * Presses `selector` with a real pointer once it is enabled (round 2's review: it called
 * el.click() in the page, no pointer).
 */
async function clickEnabled(selector: string, timeoutMs = 30_000) {
  await waitFor(
    page,
    (sel) => {
      const el = document.querySelector<HTMLButtonElement>(sel);
      return !!el && !el.disabled;
    },
    selector,
    timeoutMs,
  );
  await press(page, selector);
}

let uploaded = '';

test('Save header bakes a new header from the uploaded one and keeps the old row', async () => {
  await openHome();
  await customize();
  // An uploaded header first (WP-10.35), so the old header is a collection_media row.
  const file = join(mkdtempSync(join(tmpdir(), 'saver-fx-')), 'hall.png');
  writeFileSync(file, PNG);
  await click(page, 'Cover image: None', '[data-style-panel] button');
  await click(page, 'Upload', '[role="dialog"] button');
  await waitFor(
    page,
    () => document.querySelector('[data-cover-upload] input') !== null,
    undefined,
  );
  const input = await page.$('[data-cover-upload] input[type="file"]');
  await input!.uploadFile(file);
  const first = await poll(media, (r) => r.length === 1 && r[0].state === 'uploaded', 30_000);
  uploaded = first[0].id as string;
  await poll(props, (p) => p.cover_media === uploaded, 30_000);

  // Customize › Cover › Effect › Halftone › Save header.
  await click(page, 'Cover image: Upload', '[data-style-panel] button');
  await click(page, 'Effect', '[role="dialog"] button');
  await waitFor(page, () => document.querySelectorAll('[data-fx-tile]').length === 6, undefined);
  await page.click('[data-fx-tile="halftone"]');
  await clickEnabled('[data-save-header]');

  const rows = await poll(
    media,
    (r) => r.length === 2 && r.every((m) => m.state === 'uploaded'),
    60_000,
  );
  const styled = rows.find((m) => m.id !== uploaded)!;
  expect(styled).toMatchObject({ collection_id: seeded.ids.home, role: 'cover' });
  expect(['image/webp', 'image/png']).toContain(styled.mime);
  // The old header row is kept.
  expect(rows.find((m) => m.id === uploaded)?.deleted_at).toBeNull();
  const p = await poll(props, (v) => v.cover_media === styled.id, 30_000);
  expect(p.cover_fx).toMatchObject({
    source: { kind: 'media', id: uploaded },
    spec: { effect: 'halftone', v: 1 },
  });
});

test('Save background bakes the lamp in Dither as a faded media backdrop', async () => {
  await customize();
  await click(page, 'Backdrop: No backdrop', '[data-style-panel] button');
  await click(page, 'Image', '[role="dialog"] button');
  await waitFor(
    page,
    (id) => document.querySelector(`[data-image-choice="${id}"]`) !== null,
    seeded.ids.lamp,
  );
  await page.click(`[data-image-choice="${seeded.ids.lamp}"]`);
  await waitFor(
    page,
    () => document.querySelector('[data-background-effects]') !== null,
    undefined,
    30_000,
  );
  await page.click('[data-fx-tile="dither"]');
  // The readability line answers once the preview is drawn.
  await waitFor(
    page,
    () => document.querySelector<HTMLElement>('.fx-read')?.dataset.readability !== undefined,
    undefined,
    30_000,
  );
  await clickEnabled('[data-save-background]');

  const p = await poll(
    props,
    (v) => (v.backdrop as Record<string, unknown> | undefined)?.kind === 'media',
    60_000,
  );
  const backdrop = p.backdrop as Record<string, unknown>;
  expect(backdrop).toMatchObject({
    kind: 'media',
    mode: 'faded',
    fade: 62,
    fx: { source: { kind: 'item', id: seeded.ids.lamp }, spec: { effect: 'dither' } },
  });
  await poll(
    media,
    (r) => r.some((m) => m.id === backdrop.value && m.state === 'uploaded'),
    60_000,
  );
});

test('a reload shows both from the server, and the old header row remains', async () => {
  await page.reload();
  await openHome();
  await waitFor(
    page,
    () => !!document.querySelector<HTMLImageElement>('img[data-collection-cover]')?.src,
    undefined,
    30_000,
  );
  await waitFor(
    page,
    () => {
      const layer = document.querySelector('.page-backdrop[data-backdrop="media"] > div');
      return !!layer && getComputedStyle(layer).backgroundImage.includes('url(');
    },
    undefined,
    30_000,
  );
  const p = await props();
  const rows = await media();
  const live = rows.filter((m) => m.deleted_at == null).map((m) => m.id);
  expect(live).toContain(uploaded);
  expect(live).toContain(p.cover_media);
  expect(live).toContain((p.backdrop as Record<string, unknown>).value);
  expect(live).toHaveLength(3);
});
