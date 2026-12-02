// e2e:web_app_shell (WP-10.28, R-52, R-53, ADR-0015 §5–6, TEST-44): the installable app on a
// production build. /manifest.webmanifest and /sw.js are served from the site with the CSP; the
// service worker (no fetch handler) registers at the root; and the theme picked in one browser
// profile reaches a second profile through user_settings.web_prefs after sync, while a
// device-bound setting (keep offline) stays in the browser that set it.
import { launchFirefox, type Firefox } from '@saver/extension/e2e/firefox';
import { TestStack } from '@saver/extension/sync/testing/stack';
import type { Page } from 'puppeteer-core';
import { afterAll, beforeAll, expect, test } from 'vitest';
import {
  accountMenu,
  click,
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
let second: Firefox | undefined;
let page: Page;

beforeAll(async () => {
  seeded = await seedLibrary(stack, 'web-app-shell');
  await seeded.account.sync();
  web = await startWeb();
  page = await web.open('#/');
  await signIn(page, seeded.user);
});

afterAll(async () => {
  await second?.close();
  await web?.close();
  if (seeded) await stack.deleteUser(seeded.user.id).catch(() => undefined);
});

test('the manifest and the service worker are served from the site with the CSP', async () => {
  const manifest = await fetch(`${ORIGIN}/manifest.webmanifest`);
  expect(manifest.status).toBe(200);
  expect(manifest.headers.get('content-security-policy')).toContain("worker-src 'self'");
  const body = (await manifest.json()) as { start_url: string; display: string };
  expect(body).toMatchObject({ start_url: '/#/', display: 'standalone' });

  const sw = await fetch(`${ORIGIN}/sw.js`);
  expect(sw.status).toBe(200);
  expect(sw.headers.get('content-type')).toMatch(/javascript/);
  expect(sw.headers.get('content-security-policy')).toContain("default-src 'self'");
  const code = await sw.text();
  expect(code).not.toMatch(/addEventListener\(\s*[`'"]fetch/);
  expect(code).toMatch(/addEventListener\(\s*[`'"]push/);
  // One classic script: nothing to import.
  expect(code).not.toMatch(/^\s*import\s/m);

  const html = await (await fetch(`${ORIGIN}/`)).text();
  expect(html).toContain('rel="manifest"');
});

test('the service worker registers at the root of a production build', async () => {
  await waitFor(
    page,
    () => {
      void navigator.serviceWorker.getRegistration('/').then((r) => {
        (window as unknown as { __sw?: string }).__sw = r?.active?.scriptURL ?? '';
      });
      return ((window as unknown as { __sw?: string }).__sw ?? '').endsWith('/sw.js');
    },
    undefined,
    30_000,
  );
  const scope = await page.evaluate(
    async () => (await navigator.serviceWorker.getRegistration('/'))?.scope,
  );
  expect(scope).toBe(`${ORIGIN}/`);
});

test('a theme picked in one browser reaches another; keep offline stays put', async () => {
  await accountMenu(page, 'Settings');
  await click(page, 'Dark', '[role="dialog"] button, [role="dialog"] [role="radio"]');
  await waitFor(page, () => document.documentElement.dataset.theme === 'dark', undefined);
  await page.keyboard.press('Escape');

  // The browser pushes the key to the server.
  const prefs = async () => {
    const rows = await stack.select('user_settings', { id: `eq.${seeded.user.id}` });
    return (rows[0]?.web_prefs ?? {}) as Record<string, unknown>;
  };
  await poll(prefs, (p) => p.theme === 'dark', 30_000);
  expect(Object.keys(await prefs())).not.toContain('keepOffline');

  // A second profile signs in and shows the same theme.
  second = await launchFirefox();
  const other = await second.browser.newPage();
  await other.goto(`${ORIGIN}/#/`);
  await signIn(other, seeded.user);
  await waitFor(other, () => document.documentElement.dataset.theme === 'dark', undefined, 30_000);

  // A change there comes back here without a reload.
  await accountMenu(other, 'Settings');
  await click(other, 'Light', '[role="dialog"] button, [role="dialog"] [role="radio"]');
  await waitFor(other, () => document.documentElement.dataset.theme === 'light', undefined);
  await poll(prefs, (p) => p.theme === 'light', 30_000);
  await page.evaluate(() => window.dispatchEvent(new Event('focus')));
  await waitFor(page, () => document.documentElement.dataset.theme === 'light', undefined, 30_000);
});
