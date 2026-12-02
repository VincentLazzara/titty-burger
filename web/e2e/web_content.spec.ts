// e2e:web_content (WP-10.6): a saved article opens in a frame that runs no scripts and has no
// origin, with its images in place; a product shows its last values and when they were seen, and
// says where refresh runs.
import { TestStack } from '@saver/extension/sync/testing/stack';
import type { Page } from 'puppeteer-core';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { hasText, openCard, signIn, startWeb, waitFor, type WebHarness } from './harness';
import { seedLibrary, type Seeded } from './seed';

const stack = new TestStack();
let seeded: Seeded;
let web: WebHarness;
let page: Page;

beforeAll(async () => {
  seeded = await seedLibrary(stack, 'web-content');
  web = await startWeb();
  page = await web.open('#/all');
  await signIn(page, seeded.user);
});

afterAll(async () => {
  await web?.close();
  if (seeded) await stack.deleteUser(seeded.user.id).catch(() => undefined);
});

test('reads a saved article in a sandboxed frame', async () => {
  await openCard(page, 'How to light a small room');
  await waitFor(page, () => document.querySelector('iframe[srcdoc]') !== null, undefined, 30_000);
  const frame = await page.evaluate(() => {
    const f = document.querySelector<HTMLIFrameElement>('iframe[srcdoc]')!;
    return { sandbox: f.getAttribute('sandbox'), doc: f.srcdoc };
  });
  expect(frame.sandbox).toBe('allow-popups allow-popups-to-escape-sandbox');
  expect(frame.doc).toContain('Then add one lamp at eye level.');
  expect(frame.doc).toMatch(/<img[^>]+src="data:image\/jpeg;base64,/);
  expect(frame.doc).not.toContain('saver-asset://');
  expect(frame.doc).not.toMatch(/<script/i);
  await page.keyboard.press('Escape');
});

test('shows a product’s last values, read-only', async () => {
  await openCard(page, 'Linen curtain, oat');
  // A whole price without ".00", as on the cards (phase-7 QA #5).
  await waitFor(
    page,
    (s) => {
      const text = document.querySelector('[role="dialog"]')?.textContent ?? '';
      return text.includes(s) && !text.includes(`${s}.00`);
    },
    '$89',
  );
  await hasText(page, 'Refresh runs on your Mac or in Firefox.');
  await hasText(page, 'Sold by Example Linens');
  const refresh = await page.evaluate(() =>
    [...document.querySelectorAll('[role="dialog"] button')].some((b) =>
      /refresh/i.test(b.textContent ?? ''),
    ),
  );
  expect(refresh).toBe(false);
  await page.keyboard.press('Escape');
});
