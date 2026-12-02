// e2e:web_shell (WP-10.3, WP-10.21, WP-10.41): from the door, sign in (to Home) on the local
// stack, register as a web device, one tab at a time (a second tab waits; "Use here" moves the
// library to it), and Sign Out removes the library from this browser and goes back to the door.
import { TestStack, type ScenarioUser } from '@saver/extension/sync/testing/stack';
import { afterAll, beforeAll, expect, test } from 'vitest';
import {
  accountMenu,
  atTheDoor,
  click,
  hasText,
  poll,
  signIn,
  startWeb,
  waitFor,
  type WebHarness,
} from './harness';

const stack = new TestStack();
let user: ScenarioUser;
let web: WebHarness;

beforeAll(async () => {
  user = await stack.createUser('web-shell');
  web = await startWeb();
});

afterAll(async () => {
  await web?.close();
  if (user) await stack.deleteUser(user.id).catch(() => undefined);
});

test('signs in, keeps one tab active, and signs out', async () => {
  const first = await web.open();
  await atTheDoor(first);
  await signIn(first, user);
  await hasText(first, 'Home');
  // The new library is empty and still offers the capture bar.
  await waitFor(first, () => document.querySelector('[data-quick-note]') !== null, undefined);

  // The first sync registered this browser as a web device. Reminders never target it.
  const devices = await poll(
    () => stack.select('devices', { user_id: `eq.${user.id}` }),
    (rows) => rows.length > 0,
  );
  expect(devices[0]).toMatchObject({ platform: 'web', notifications: 'unknown' });
  expect(String(devices[0].name)).toMatch(/^Web · Firefox on /);

  // A second tab waits for the first.
  const second = await web.open();
  await hasText(second, 'Saver is open in another tab');
  await click(second, 'Use here');
  await waitFor(
    second,
    () => document.querySelector('nav[aria-label]') !== null,
    undefined,
    30_000,
  );
  await hasText(first, 'Saver is open in another tab');

  // Sign Out: confirm, then the account database is gone from this browser.
  const names = () => second.evaluate(async () => (await indexedDB.databases()).map((d) => d.name));
  expect((await names()).some((name) => name?.includes(user.id))).toBe(true);
  await accountMenu(second, 'Sign out');
  await hasText(second, 'Sign out of this browser?');
  await click(second, 'Sign out', '[role="alertdialog"] button, [role="dialog"] button');
  await atTheDoor(second);
  // The waiting tab takes the lock back and finds no account either.
  await atTheDoor(first);
  expect((await names()).some((name) => name?.includes(user.id))).toBe(false);
});
