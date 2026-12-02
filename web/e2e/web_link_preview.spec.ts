// e2e:web_link_preview (WP-10.12, ADR-0013 §2): a saved web page shows what it looks like. A
// bookmark saved with a page screenshot shows it on its card (the top of the page, full bleed,
// with the site's icon and address, its name, title and description) and in the overlay, in a
// browser frame labeled a screenshot, with the page's description in the details and never the user's note.
// A bookmark saved without previews gets them from the preview queue (web/src/core/previews.ts):
// the tab's call to the `link-preview` Edge Function is answered by a stub through Puppeteer's
// request interception (WebDriver BiDi network interception, as extension/e2e/save_item.spec.ts
// uses it), so no real site is read. The stub's images are put in Storage first, at the
// caller's derived prefix, as the function stores them; the web writes the asset rows and the
// engine's upload verifies those objects. The CORS preflight is answered by the stub when
// Firefox lets it be intercepted, else by the local function itself (localhost:5175 is allowed).
import { createHash } from 'node:crypto';
import { loadStack } from '@saver/extension/blob/test-stack';
import { uuid7 } from '@saver/extension/sync/hlc';
import { TestStack } from '@saver/extension/sync/testing/stack';
import type { HTTPRequest, Page } from 'puppeteer-core';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { t } from '../src/messages/t';
import {
  click,
  findCard,
  hasText,
  openCard,
  ORIGIN,
  poll,
  signIn,
  startWeb,
  waitFor,
  type WebHarness,
} from './harness';
import { picture, seedLibrary, type Seeded } from './seed';

const stack = new TestStack();
let seeded: Seeded;
let web: WebHarness;
let page: Page;

const PAGE = 'Lisbon tram map';
const card = `[data-item][aria-label="${PAGE}"]`;

// A bookmark another device saved without previews; its title is the user's.
const FRESH = 'Tile painting workshop';
const FRESH_URL = 'https://www.azulejaria.example.net/workshops/saturday';
const freshCard = `[data-item][aria-label="${FRESH}"]`;
const FUNCTION = `${loadStack().url}/functions/v1/link-preview`;
const CORS = {
  'access-control-allow-origin': ORIGIN,
  'access-control-allow-methods': 'POST, OPTIONS',
  'access-control-allow-headers': 'authorization, apikey, content-type, x-client-info',
  vary: 'Origin',
};
let stubReply: Record<string, unknown> = {};
/** The pages the stub was asked about (when the browser shows the request body). */
const asked: string[] = [];
let calls = 0;

async function stored(role: 'preview' | 'icon', bytes: Uint8Array, url: string) {
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const storagePath = `${seeded.user.id}/${sha256}`;
  await stack.serviceUpload('derived', storagePath, bytes, 'image/jpeg');
  const size = role === 'preview' ? [1200, 630] : [180, 180];
  return {
    role,
    acquisition: 'server_fetch',
    bucket: 'derived',
    storage_path: storagePath,
    sha256,
    bytes: bytes.length,
    mime: 'image/jpeg',
    width: size[0],
    height: size[1],
    source_image_url: url,
    final_url: url,
  };
}

function stub(request: HTTPRequest): void {
  if (request.url() !== FUNCTION) {
    void request.continue();
    return;
  }
  if (request.method() === 'OPTIONS') {
    void request.respond({ status: 204, headers: CORS, body: '' });
    return;
  }
  calls++;
  try {
    const body = JSON.parse(request.postData() ?? '{}') as { url?: string };
    if (body.url) asked.push(body.url);
  } catch {
    // The body is not always available over BiDi; the calls are counted anyway.
  }
  void request.respond({
    status: 200,
    headers: CORS,
    contentType: 'application/json',
    body: JSON.stringify(stubReply),
  });
}

beforeAll(async () => {
  seeded = await seedLibrary(stack, 'web-link-preview');
  // The user's note on the page: it must not stand in for the page's description.
  await seeded.account.editNote(seeded.ids.bookmark, 'Ask about the 28 at night');
  seeded.ids.fresh = uuid7();
  await seeded.account.write('items', seeded.ids.fresh, {
    type: 'bookmark',
    title: FRESH,
    source_url: FRESH_URL,
    source_domain: 'azulejaria.example.net',
  });
  await seeded.account.sync();
  stubReply = {
    title: 'Saturday workshops · Azulejaria',
    description: 'Paint your own tile in three hours, glaze included. Saturdays at ten.',
    siteName: 'Azulejaria',
    themeColor: '#1f5fa8',
    canonical: FRESH_URL,
    preview: await stored(
      'preview',
      await picture(1200, 630, 212, 51),
      'https://www.azulejaria.example.net/og.jpg',
    ),
    icon: await stored(
      'icon',
      await picture(180, 180, 30, 52),
      'https://www.azulejaria.example.net/apple-touch-icon.png',
    ),
  };
  web = await startWeb();
  page = await web.open('#/all');
  // Desktop first (F16): the cards' pictures load as they come into view.
  await page.setViewport({ width: 1280, height: 1000 });
  // Before signing in: the queue starts with the library.
  await page.setRequestInterception(true);
  page.on('request', stub);
  await signIn(page, seeded.user);
});

afterAll(async () => {
  await web?.close();
  if (seeded) await stack.deleteUser(seeded.user.id).catch(() => undefined);
});

test('the card shows the page screenshot, the site and the description', async () => {
  await findCard(page, PAGE);
  await waitFor(
    page,
    (s) => document.querySelector(`${s} [data-panel]`)?.getAttribute('data-panel') === 'screenshot',
    card,
  );
  // The screenshot loads through the display cache, anchored at the top of the page.
  await waitFor(
    page,
    (s) => {
      const img = document.querySelector<HTMLImageElement>(`${s} [data-panel] img`);
      return Boolean(img?.complete && img.naturalWidth === 1600);
    },
    card,
    30_000,
  );
  const shown = await page.evaluate((s) => {
    const el = document.querySelector<HTMLElement>(s)!;
    const img = el.querySelector<HTMLImageElement>('[data-panel] img')!;
    return { text: el.innerText, position: getComputedStyle(img).objectPosition };
  }, card);
  // The website card names the site beside its icon.
  expect(shown.text).toContain('Carris');
  expect(shown.text).toContain(PAGE);
  expect(shown.text).toContain('Every tram, bus and lift in Lisbon');
  // The user's note shows under the description, in its own style (WP-10.22, LIB-15).
  expect(shown.text).toContain('Ask about the 28');
  expect(shown.position.startsWith('50% 0')).toBe(true);
  // No caption under it: the words are inside the card.
  expect(
    await page.evaluate(
      (s) => document.querySelector(s)!.querySelectorAll(':scope > div').length,
      card,
    ),
  ).toBe(1);
});

test('the overlay shows it in a browser frame, labeled, with the site’s identity', async () => {
  await openCard(page, PAGE);
  await waitFor(page, () => document.querySelector('[data-frame="browser"]') !== null, undefined);
  // Direction A: the site in the frame's bar, labeled a screenshot, and when it was taken under it.
  const frame = await page.evaluate(() => {
    const el = document.querySelector<HTMLElement>('[data-frame="browser"]')!;
    return {
      address: el.querySelector('[aria-label="Address of the saved page"]')?.textContent ?? '',
      bar: el.textContent ?? '',
      label: el.querySelector('figcaption')?.textContent ?? '',
    };
  });
  expect(frame.address).toContain('carris.pt');
  expect(frame.bar).toContain('Screenshot');
  expect(frame.label.startsWith(t('media.asSaved', { date: '' }))).toBe(true);
  await waitFor(
    page,
    () => {
      const img = document.querySelector<HTMLImageElement>(
        '[data-frame="browser"] img[alt="Page screenshot"]',
      );
      return Boolean(img?.complete && img.naturalWidth > 0);
    },
    undefined,
    30_000,
  );
  // The page's identity is the details column's head: its site (linked), its description, and
  // Open site; the user's note is on the note sheet there, never in the pane.
  const pane = await page.evaluate(
    () => document.querySelector<HTMLElement>('[data-pane="link"]')!.innerText,
  );
  expect(pane).not.toContain('Ask about the 28');
  const head = await page.evaluate(() => {
    const d = document.querySelector<HTMLElement>('[data-overlay-details]')!;
    const a = d.querySelector<HTMLAnchorElement>('[data-overlay-meta] a');
    return {
      description: d.querySelector('[data-overlay-description]')?.textContent ?? '',
      primary: d.querySelector('[data-primary-action="open"]')?.textContent ?? '',
      href: a?.href,
      rel: a?.rel,
      target: a?.target,
    };
  });
  expect(head.description).toContain('Every tram, bus and lift in Lisbon');
  expect(head.primary).toBe('Open site');
  expect(head).toMatchObject({ href: 'https://www.carris.pt/en/map', target: '_blank' });
  expect(head.rel).toContain('noopener');
  await page.keyboard.press('Escape');
});

test('a bookmark without previews gets them from link-preview, and keeps its title', async () => {
  await findCard(page, FRESH);
  await waitFor(
    page,
    (s) => document.querySelector(`${s} [data-panel]`)?.getAttribute('data-panel') === 'preview',
    freshCard,
    45_000,
  );
  await waitFor(
    page,
    (s) => {
      const img = document.querySelector<HTMLImageElement>(`${s} [data-panel] img`);
      return Boolean(img?.complete && img.naturalWidth === 1200);
    },
    freshCard,
    30_000,
  );
  const text = await page.evaluate(
    (s) => document.querySelector<HTMLElement>(s)!.innerText,
    freshCard,
  );
  expect(text.toLowerCase()).toContain('azulejaria');
  expect(text).toContain(FRESH);
  expect(text).toContain('Paint your own tile');
  // Only the bookmark that needed it was asked about: the seeded ones were looked up at save.
  if (asked.length) expect(new Set(asked)).toEqual(new Set([FRESH_URL]));

  // On the server: the asset rows as the extension writes them, uploaded, and the item's fields.
  const select = (table: string, filter: Record<string, string>) =>
    stack.select(table, { user_id: `eq.${seeded.user.id}`, ...filter }) as Promise<
      Record<string, unknown>[]
    >;
  const assets = await poll(
    () => select('assets', { item_id: `eq.${seeded.ids.fresh}` }),
    (rows) => rows.length === 2 && rows.every((r) => r.state === 'uploaded'),
    30_000,
  );
  const preview = assets.find((a) => a.role === 'preview')!;
  const icon = assets.find((a) => a.role === 'icon')!;
  for (const [row, meta] of [
    [preview, stubReply.preview],
    [icon, stubReply.icon],
  ] as const) {
    const m = meta as Record<string, unknown>;
    expect(row).toMatchObject({
      acquisition: 'server_fetch',
      bucket: 'derived',
      storage_path: m.storage_path,
      sha256: m.sha256,
      bytes: m.bytes,
      mime: 'image/jpeg',
      source_image_url: m.source_image_url,
      state: 'uploaded',
    });
  }
  const [item] = await poll(
    () => select('items', { id: `eq.${seeded.ids.fresh}` }),
    (rows) => rows[0]?.cover_asset_id === preview.id,
  );
  expect(item).toMatchObject({
    title: FRESH,
    source_site_name: 'Azulejaria',
    source_theme_color: '#1f5fa8',
    cover_asset_id: preview.id,
  });
  expect(item.source_description).toContain('Paint your own tile');
  expect(item.preview_checked_at).not.toBeNull();
});

test('"Refresh preview" in the overlay looks it up again and says what it found', async () => {
  const before = calls;
  await openCard(page, FRESH);
  // With nothing to say about the preview, Refresh preview waits in the action row's More menu.
  await page.click('[data-item-dock] [data-more]');
  await click(page, 'Refresh preview', '[role="menuitem"]');
  await hasText(page, t('preview.unchanged'));
  expect(calls).toBeGreaterThan(before);
  await page.keyboard.press('Escape');
});
