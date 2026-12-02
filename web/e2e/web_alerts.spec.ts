// e2e:web_alerts (WP-10.26, R-36 to R-40): a saved lot that ends in 9 minutes. Notifications are
// allowed in this Firefox profile. The tab that holds the library shows one toast for the lot's
// 10-minute alert, and no second one after a reload (the browser remembers fired alerts in
// WebLocalDB). Auctions shows the lot in the `now` color with a countdown that ticks every second,
// and the sidebar badge counts it.
import { uuid7 } from '@saver/extension/sync/hlc';
import { TestStack } from '@saver/extension/sync/testing/stack';
import type { Page } from 'puppeteer-core';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { click, hasText, signIn, startWeb, waitFor, type WebHarness } from './harness';
import { seedLibrary, type Seeded } from './seed';

const TITLE = 'Brass Wall Clock';
const MESSAGE = `${TITLE} ends within 10 minutes`;

const stack = new TestStack();
let seeded: Seeded;
let lotId: string;
let web: WebHarness;
let page: Page;

beforeAll(async () => {
  seeded = await seedLibrary(stack, 'web-alerts');
  const now = Date.now();
  lotId = uuid7();
  await seeded.account.write('items', lotId, {
    type: 'auction',
    title: TITLE,
    source_url: 'https://bid.enlistedauctions.com/ui/auctions/172903/26890199',
    source_domain: 'bid.enlistedauctions.com',
  });
  await seeded.account.write('auction_details', lotId, {
    kind: 'timed',
    currency: 'USD',
    refresh_capability: 'unattended',
    house: 'Enlisted Auctions',
    house_color: '#be1e2e',
    observed_status: 'open',
    observed_current_bid: 12,
    observed_ends_at: new Date(now + 9 * 60_000).toISOString(),
    observed_at: new Date(now).toISOString(),
    observed_by: 'capture',
  });
  await seeded.account.sync();
  web = await startWeb({ prefs: { 'permissions.default.desktop-notification': 1 } });
  page = await web.open('#/auctions');
  await signIn(page, seeded.user);
});

afterAll(async () => {
  await web?.close();
  if (seeded) await stack.deleteUser(seeded.user.id).catch(() => undefined);
});

const toastCount = () =>
  page.evaluate(
    (m) =>
      [...document.querySelectorAll('[role="status"], [role="alert"]')].filter((e) =>
        e.textContent?.includes(m),
      ).length,
    MESSAGE,
  );

test('the 10-minute alert shows one toast with Open', async () => {
  expect(await page.evaluate(() => Notification.permission)).toBe('granted');
  await hasText(page, MESSAGE, 40_000);
  expect(await toastCount()).toBe(1);
  // The next looks (every 15 s) show nothing new.
  await new Promise((r) => setTimeout(r, 17_000));
  expect(await toastCount()).toBeLessThanOrEqual(1);
});

test('the lot shows in the now color with a countdown that ticks each second', async () => {
  await hasText(page, TITLE);
  // Auctions starts on cards (WP-10.37); the table's Ends column is in its List layout.
  await click(page, 'Layout');
  await click(page, 'List', '[role="radio"]');
  await page.keyboard.press('Escape');
  await waitFor(page, () => document.querySelector('[data-lot]') !== null, undefined);
  const read = () =>
    page.evaluate((id) => {
      const li = document.querySelector<HTMLElement>(`[data-lot="${id}"]`);
      const chip = li?.querySelector<HTMLElement>('[data-col="ends"] [data-countdown]');
      const dot = chip?.querySelector<HTMLElement>('.countdown-dot');
      const probe = document.createElement('span');
      probe.style.backgroundColor = 'var(--auc-now)';
      li?.append(probe);
      const want = getComputedStyle(probe).backgroundColor;
      probe.remove();
      return {
        level: chip?.getAttribute('data-urgency'),
        text: chip?.textContent ?? '',
        dot: dot ? getComputedStyle(dot).backgroundColor : null,
        want,
      };
    }, lotId);
  const first = await read();
  expect(first.level).toBe('now');
  expect(first.text).toMatch(/^\d{1,2}:\d{2}$/);
  expect(first.dot).toBe(first.want);
  await new Promise((r) => setTimeout(r, 2_200));
  const second = await read();
  expect(second.text).toMatch(/^\d{1,2}:\d{2}$/);
  expect(second.text).not.toBe(first.text);
});

test('the sidebar badge counts the lot ending within 24 hours, in the now level', async () => {
  await waitFor(
    page,
    () => {
      const b = document.querySelector<HTMLElement>('[data-auction-badge]');
      return b?.getAttribute('data-level') === 'now' && /^1\b/.test(b.innerText.trim());
    },
    undefined,
  );
});

test('a reload shows no second toast for the same alert', async () => {
  await page.reload();
  await hasText(page, TITLE, 30_000);
  // Longer than one look (15 s) after the library is back.
  await new Promise((r) => setTimeout(r, 20_000));
  expect(await toastCount()).toBe(0);
});
