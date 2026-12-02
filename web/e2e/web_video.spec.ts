// e2e:web_video (WP-10.60): videos, on a production build under the CSP. An mp4 dropped on Home
// saves as a stored video (its original and a poster thumbnail uploaded, the poster its cover, its
// running time in source_facts); its card plays it muted under the pointer from a Storage signed
// URL (media-src), and stops when the pointer leaves; opened, the overlay's player plays it. A
// linked YouTube video opens in the youtube-nocookie player (frame-src), sent with the page's
// origin as its Referer (YouTube refuses an embed without one); the player's request is answered
// by a stub, so no real site is read. No CSP violation is reported along the way.
import { readFileSync } from 'node:fs';
import { loadStack } from '@saver/extension/blob/test-stack';
import { uuid7 } from '@saver/extension/sync/hlc';
import { TestStack } from '@saver/extension/sync/testing/stack';
import type { HTTPRequest, Page } from 'puppeteer-core';
import { afterAll, beforeAll, expect, test } from 'vitest';
import {
  card,
  findCard,
  hasText,
  ORIGIN,
  poll,
  signIn,
  startWeb,
  waitFor,
  type WebHarness,
} from './harness';
import { seedLibrary, type Seeded } from './seed';

const stack = new TestStack();
let seeded: Seeded;
let web: WebHarness;
let page: Page;

const CLIP = readFileSync(new URL('./fixtures/harbour.mp4', import.meta.url));
const NAME = 'harbour.mp4';
const TALK = 'A talk on azulejos';
const YOUTUBE_ID = 'dQw4w9WgXcQ';
const EMBED = `https://www.youtube-nocookie.com/embed/${YOUTUBE_ID}`;
const embedRequests: { url: string; referer: string | undefined }[] = [];

function stub(request: HTTPRequest): void {
  if (request.url().startsWith('https://www.youtube-nocookie.com/')) {
    embedRequests.push({ url: request.url(), referer: request.headers().referer });
    void request.respond({
      status: 200,
      contentType: 'text/html',
      body: '<!doctype html><title>player</title><p>player</p>',
    });
    return;
  }
  void request.continue();
}

/** Records every CSP violation the page reports. */
async function watchCsp(): Promise<void> {
  await page.evaluate(() => {
    const w = window as unknown as { __csp?: string[] };
    w.__csp = [];
    document.addEventListener('securitypolicyviolation', (e) =>
      w.__csp!.push(`${e.violatedDirective} ${e.blockedURI}`),
    );
  });
}
const violations = () =>
  page.evaluate(() => (window as unknown as { __csp?: string[] }).__csp ?? []);

beforeAll(async () => {
  seeded = await seedLibrary(stack, 'web-video');
  await seeded.account.write('items', uuid7(), {
    type: 'video',
    title: TALK,
    source_url: `https://www.youtube.com/watch?v=${YOUTUBE_ID}`,
    source_domain: 'youtube.com',
    source_kind: 'video',
    source_kind_by: 'page',
  });
  await seeded.account.sync();
  web = await startWeb();
  page = await web.open('#/');
  await page.setRequestInterception(true);
  page.on('request', stub);
  await signIn(page, seeded.user);
  await waitFor(page, () => document.querySelector('[data-quick-note]') !== null, undefined);
  await watchCsp();
});

afterAll(async () => {
  await web?.close();
  if (seeded) await stack.deleteUser(seeded.user.id).catch(() => undefined);
});

test('an mp4 dropped on Home saves as a stored video with its poster', async () => {
  await page.evaluate(
    async (b64, name) => {
      const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
      const data = new DataTransfer();
      data.items.add(new File([bytes], name, { type: 'video/mp4' }));
      const fire = (type: string) =>
        document.body.dispatchEvent(
          new DragEvent(type, { dataTransfer: data, bubbles: true, cancelable: true }),
        );
      fire('dragenter');
      fire('dragover');
      fire('drop');
    },
    CLIP.toString('base64'),
    NAME,
  );
  await hasText(page, 'Saved 1 item');
  const items = await poll(
    () =>
      stack.select('items', {
        user_id: `eq.${seeded.user.id}`,
        type: 'eq.video',
        captured_by: 'eq.web',
      }),
    (r) => r.length === 1 && r[0].cover_asset_id != null,
    30_000,
  );
  const item = items[0];
  expect(item).toMatchObject({ title: NAME, source_kind: 'video', source_kind_by: 'page' });
  expect(Number((item.source_facts as { duration?: number }).duration)).toBeCloseTo(3, 0);
  const assets = await poll(
    () => stack.select('assets', { item_id: `eq.${item.id}` }),
    (r) => r.length === 2 && r.every((a) => a.state === 'uploaded'),
    60_000,
  );
  const original = assets.find((a) => a.role === 'original')!;
  const thumb = assets.find((a) => a.role === 'thumbnail')!;
  expect(original).toMatchObject({
    mime: 'video/mp4',
    width: 192,
    height: 108,
    bucket: 'originals',
  });
  expect(Number(original.bytes)).toBe(CLIP.length);
  expect(thumb.bucket).toBe('derived');
  expect(String(thumb.mime)).toMatch(/^image\/(jpeg|webp)$/);
  expect(item.cover_asset_id).toBe(thumb.id);
});

test('its card plays it under the pointer, streamed from Storage, and stops on leave', async () => {
  // The upload is done: a fresh load reads the uploaded row, so the card streams a signed URL.
  await page.reload();
  await waitFor(page, () => document.querySelector('nav[aria-label]') !== null, undefined, 30_000);
  await watchCsp();
  await findCard(page, NAME);
  const sel = card(NAME);
  await page.evaluate((s) => document.querySelector(s)?.scrollIntoView({ block: 'center' }), sel);
  await page.hover(sel);
  await waitFor(
    page,
    (s) => {
      const v = document
        .querySelector(s)
        ?.closest('[data-item]')
        ?.querySelector<HTMLVideoElement>('video[data-hover-video][data-playing]');
      return !!v && !v.paused && v.currentTime > 0;
    },
    sel,
    20_000,
  );
  const src = await page.evaluate(
    (s) =>
      document
        .querySelector(s)!
        .closest('[data-item]')!
        .querySelector<HTMLVideoElement>('video[data-hover-video]')!.currentSrc,
    sel,
  );
  expect(src.startsWith(`${loadStack().url}/storage/v1/object/sign/originals/`)).toBe(true);
  expect(
    await page.evaluate(() => document.querySelectorAll('video[data-hover-video]').length),
  ).toBe(1);
  await page.mouse.move(1, 1);
  await waitFor(page, () => document.querySelector('video[data-hover-video]') === null, undefined);
  expect(await violations()).toEqual([]);
});

test('opened, the overlay’s player plays it', async () => {
  const sel = card(NAME);
  await page.evaluate((s) => {
    const el = document.querySelector(s)!.closest('[data-item]')!;
    el.dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
  }, sel);
  await waitFor(
    page,
    () => document.querySelector('[role="dialog"][aria-modal]') !== null,
    undefined,
  );
  await waitFor(
    page,
    () => {
      const v = document.querySelector<HTMLVideoElement>('video[data-video-player="stored"]');
      return !!v && v.readyState >= 2 && v.currentTime > 0;
    },
    undefined,
    20_000,
  );
  const player = await page.evaluate(() => {
    const v = document.querySelector<HTMLVideoElement>('video[data-video-player="stored"]')!;
    return { controls: v.controls, src: v.currentSrc, poster: v.poster };
  });
  expect(player.controls).toBe(true);
  expect(player.src.startsWith(`${loadStack().url}/storage/v1/object/sign/originals/`)).toBe(true);
  expect(player.poster.startsWith('blob:')).toBe(true);
  // Storage answers the player's Range requests, and Download's `download` parameter makes the
  // same signed URL an attachment under the item's name.
  const range = await fetch(player.src, { headers: { range: 'bytes=0-15' } });
  expect(range.status).toBe(206);
  expect(new Uint8Array(await range.arrayBuffer()).length).toBe(16);
  const attachment = await fetch(`${player.src}&download=${encodeURIComponent(NAME)}`, {
    headers: { range: 'bytes=0-0' },
  });
  await attachment.arrayBuffer();
  expect(attachment.headers.get('content-disposition')).toContain('attachment');
  expect(attachment.headers.get('content-disposition')).toContain(NAME);
  // Download stays the primary action.
  expect(
    await page.evaluate(() =>
      document.querySelector('[data-item-dock]')?.getAttribute('data-primary'),
    ),
  ).toBe('download');
  expect(await violations()).toEqual([]);
  await page.keyboard.press('Escape');
  await waitFor(
    page,
    () => document.querySelector('[role="dialog"][aria-modal]') === null,
    undefined,
  );
});

test('a linked YouTube video opens in the no-cookie player, sent with a Referer', async () => {
  await findCard(page, TALK);
  await page.evaluate((s) => {
    document
      .querySelector(s)!
      .closest('[data-item]')!
      .dispatchEvent(new MouseEvent('dblclick', { bubbles: true }));
  }, card(TALK));
  await waitFor(
    page,
    () => document.querySelector('iframe[data-video-embed="youtube"]') !== null,
    undefined,
  );
  const frame = await page.evaluate(() => {
    const f = document.querySelector<HTMLIFrameElement>('iframe[data-video-embed]')!;
    return { src: f.src, referrerPolicy: f.referrerPolicy, allow: f.allow };
  });
  expect(frame.src.startsWith(EMBED)).toBe(true);
  expect(frame.referrerPolicy).toBe('strict-origin-when-cross-origin');
  expect(frame.allow).toContain('autoplay');
  const asked = await poll(
    async () => embedRequests,
    (r) => r.length > 0,
    15_000,
  );
  expect(asked[0].url.startsWith(EMBED)).toBe(true);
  expect(asked[0].referer).toBe(`${ORIGIN}/`);
  expect(await violations()).toEqual([]);
});
