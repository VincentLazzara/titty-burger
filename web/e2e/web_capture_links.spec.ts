// e2e:web_capture_links (AU-6): links pasted with a real ⌘V (the system clipboard, not a built
// ClipboardEvent) save as bookmarks, one per URL. In the sidebar's capture field: two links on two
// lines save on Enter as two bookmarks, and "title + link" (what share sheets give) saves on ⌘↵ as
// one bookmark with that title. Outside a field: two links save at once. Each lands on the server.
// A drop of several links is vitest:web_capture (the harness cannot finish a native drop).
import { TestStack } from '@saver/extension/sync/testing/stack';
import type { Page } from 'puppeteer-core';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { t } from '../src/messages/t';
import { hasText, poll, signIn, startWeb, waitFor, type WebHarness } from './harness';
import { seedLibrary, type Seeded } from './seed';

const stack = new TestStack();
let seeded: Seeded;
let web: WebHarness;
let page: Page;

const MOD = process.platform === 'darwin' ? 'Meta' : 'Control';
const FIELD = '[data-capture-bar][data-variant="side"] [data-quick-note]';

beforeAll(async () => {
  seeded = await seedLibrary(stack, 'web-capture-links');
  // The async clipboard without a prompt (test builds only), so the test can fill it.
  web = await startWeb({
    prefs: {
      'dom.events.testing.asyncClipboard': true,
      'dom.events.asyncClipboard.clipboardItem': true,
    },
  });
  page = await web.open('#/');
  await page.setViewport({ width: 1280, height: 900 });
  await signIn(page, seeded.user);
}, 120_000);

afterAll(async () => {
  await web?.close();
  if (seeded) await stack.deleteUser(seeded.user.id).catch(() => undefined);
});

const toClipboard = (text: string) =>
  page.evaluate(async (t) => {
    await navigator.clipboard.write([
      new ClipboardItem({ 'text/plain': new Blob([t], { type: 'text/plain' }) }),
    ]);
  }, text);

async function chord(key: string) {
  await page.keyboard.down(MOD);
  await page.keyboard.press(key as never);
  await page.keyboard.up(MOD);
}

/** The user's bookmarks on the server, by URL: their titles. */
async function serverBookmarks(urls: string[]): Promise<Record<string, unknown>> {
  const rows = await poll(
    () => stack.select('items', { user_id: `eq.${seeded.user.id}`, type: 'eq.bookmark' }),
    (list) => urls.every((u) => list.some((r) => r.source_url === u)),
  );
  return Object.fromEntries(
    rows.filter((r) => urls.includes(r.source_url as string)).map((r) => [r.source_url, r.title]),
  );
}

const fieldValue = () => page.$eval(FIELD, (el) => (el as HTMLTextAreaElement).value);

test('two links pasted on two lines save on Enter as two bookmarks', async () => {
  const one = 'https://example.com/one';
  const two = 'https://example.org/two';
  await page.click(FIELD);
  await toClipboard(`${one}\n${two}\n`);
  await chord('v');
  await waitFor(
    page,
    (sel) => (document.querySelector(sel) as HTMLTextAreaElement).value.includes('two'),
    FIELD,
  );
  await hasText(page, t('capture.linksReady', { count: 2 }));
  await page.keyboard.press('Enter');
  await hasText(page, '2 links saved');
  expect(await fieldValue()).toBe('');
  expect(await serverBookmarks([one, two])).toEqual({ [one]: null, [two]: null });
});

test('"title + link" pasted saves on ⌘↵ as one bookmark with that title', async () => {
  const lamp = 'https://example.com/lamp';
  await page.click(FIELD);
  await toClipboard(`Great lamp\n${lamp}`);
  await chord('v');
  await waitFor(
    page,
    (sel) => (document.querySelector(sel) as HTMLTextAreaElement).value.includes('lamp'),
    FIELD,
  );
  await chord('Enter');
  await hasText(page, 'Link saved');
  expect(await fieldValue()).toBe('');
  expect(await serverBookmarks([lamp])).toEqual({ [lamp]: 'Great lamp' });
});

test('two links pasted outside a field save at once as two bookmarks', async () => {
  const a = 'https://example.net/a';
  const b = 'https://example.net/b';
  // Esc in the capture field closes it and lets the focus go: no field has it.
  await page.click(FIELD);
  await page.keyboard.press('Escape');
  await waitFor(page, () => !document.activeElement?.closest('input, textarea'), undefined);
  await toClipboard(`${a}\n${b}`);
  await chord('v');
  await hasText(page, 'Saved 2 items');
  expect(await serverBookmarks([a, b])).toEqual({ [a]: null, [b]: null });
});
