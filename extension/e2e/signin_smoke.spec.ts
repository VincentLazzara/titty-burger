// e2e:signin_smoke (WP-0.9): the dev build installs in Firefox over WebDriver BiDi, signs in a
// local test user from the options page, and pushes a change (a synced setting) to the stack.
import { afterAll, beforeAll, expect, test } from 'vitest';
import { TestStack, type ScenarioUser } from '../src/sync/testing/stack';
import { startHarness, waitFor, type Harness } from './harness';

const stack = new TestStack();
let user: ScenarioUser;
let harness: Harness;

beforeAll(async () => {
  user = await stack.createUser('e2e');
  harness = await startHarness();
});

afterAll(async () => {
  await harness?.close();
  if (user) await stack.deleteUser(user.id).catch(() => undefined);
});

async function poll<T>(read: () => Promise<T>, done: (value: T) => boolean, ms = 20_000) {
  const deadline = Date.now() + ms;
  let value = await read();
  while (!done(value) && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 300));
    value = await read();
  }
  return value;
}

test('installs, signs in a local user and pushes a change', async () => {
  const page = await harness.openExtensionPage('options/options.html');
  await waitFor(page, () => document.querySelector('#dev-email') !== null, undefined);
  expect(await page.title()).toBe('Saver settings');

  // BiDi input actions do not reach extension pages (privileged scope); scripts do.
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

  // The first sync registered this install as a Firefox device.
  const devices = await poll(
    () => stack.select('devices', { user_id: `eq.${user.id}` }),
    (rows) => rows.length > 0,
  );
  expect(devices[0]).toMatchObject({ platform: 'firefox' });

  // A synced setting: a local write, then a push from the event page.
  await page.evaluate(() => {
    const input = document.querySelector<HTMLInputElement>('#min-size')!;
    input.value = '321';
    input.dispatchEvent(new Event('change'));
  });
  const settings = await poll(
    () => stack.select('user_settings', { id: `eq.${user.id}` }),
    (rows) => rows[0]?.min_image_px === 321,
  );
  expect(settings[0]).toMatchObject({ user_id: user.id, min_image_px: 321 });
  await waitFor(
    page,
    () => document.querySelector('#sync-status')?.textContent?.includes('synced') ?? false,
    undefined,
  );

  // The popup shell opens and shows its "Recent saves" list.
  const popup = await harness.openExtensionPage('popup/popup.html');
  await waitFor(
    popup,
    () => document.querySelector<HTMLElement>('#recent-empty')?.hidden === false,
    undefined,
  );
  expect(await popup.$eval('h1', (h) => h.textContent)).toBe('Recent saves');
});
