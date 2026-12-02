// e2e:diagnostics_export (WP-0.12): in Firefox the event page logs a sync to storage.local, and
// the options page exports the log with the sync state and no account email or content.
import { afterAll, beforeAll, expect, test } from 'vitest';
import { TestStack, type ScenarioUser } from '../src/sync/testing/stack';
import { startHarness, waitFor, type Harness } from './harness';

const stack = new TestStack();
let user: ScenarioUser;
let harness: Harness;

beforeAll(async () => {
  user = await stack.createUser('e2e-diag');
  harness = await startHarness();
});

afterAll(async () => {
  await harness?.close();
  if (user) await stack.deleteUser(user.id).catch(() => undefined);
});

test('exports the log and the sync state without content', async () => {
  const page = await harness.openExtensionPage('options/options.html');
  await waitFor(page, () => document.querySelector('#dev-email') !== null, undefined);
  await page.evaluate(
    (email, password) => {
      document.querySelector<HTMLInputElement>('#dev-email')!.value = email;
      document.querySelector<HTMLInputElement>('#dev-password')!.value = password;
      document.querySelector<HTMLButtonElement>('#dev-submit')!.click();
    },
    user.email,
    user.password,
  );
  await waitFor(
    page,
    (email) => document.querySelector('#account-status')?.textContent?.includes(email) ?? false,
    user.email,
  );
  await waitFor(
    page,
    () => document.querySelector('#sync-status')?.textContent?.includes('synced') ?? false,
    undefined,
  );

  const text = await page.evaluate(
    () =>
      browser.runtime.sendMessage({ cmd: 'exportDiagnostics' }) as Promise<{
        ok: boolean;
        value: string;
      }>,
  );
  expect(text.ok).toBe(true);
  const report = JSON.parse(text.value) as {
    format: number;
    platform: string;
    account: { user_id: string; registered: boolean; outbox: { total: number } };
    log: { n: number; event: string }[];
  };
  expect(report).toMatchObject({
    format: 1,
    platform: 'firefox',
    account: { user_id: user.id, registered: true, outbox: { total: 0 } },
  });
  const events = report.log.map((e) => e.event);
  expect(events).toContain('start');
  expect(events).toContain('sync_finished');
  expect(report.log.map((e) => e.n)).toEqual([...report.log.map((e) => e.n)].sort((a, b) => a - b));
  expect(text.value).not.toContain(user.email);

  await page.evaluate(() =>
    document.querySelector<HTMLButtonElement>('#diagnostics-export')!.click(),
  );
  await waitFor(
    page,
    () => (document.querySelector('#diagnostics-status')?.textContent ?? '') !== '',
    undefined,
  );
  expect(await page.$eval('#diagnostics-status', (el) => el.textContent)).toBe(
    'The file is in your downloads.',
  );
});
