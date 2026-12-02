// e2e:web_organize (WP-10.5): favorite, pin, tag and a note made in the browser reach a Mac, and a
// Mac's tag reaches the browser. The browser pushes soon after each change. Pin is offered on a
// collection page only (WP-10.37), so the chair is opened from Kitchen.
import { TestStack } from '@saver/extension/sync/testing/stack';
import type { Page } from 'puppeteer-core';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { card, click, openCard, poll, signIn, startWeb, waitFor, type WebHarness } from './harness';
import { seedLibrary, type Seeded } from './seed';

const stack = new TestStack();
let seeded: Seeded;
let web: WebHarness;
let page: Page;

beforeAll(async () => {
  seeded = await seedLibrary(stack, 'web-organize');
  web = await startWeb();
  page = await web.open('#/all');
  await signIn(page, seeded.user);
});

afterAll(async () => {
  await web?.close();
  if (seeded) await stack.deleteUser(seeded.user.id).catch(() => undefined);
});

/** The Mac pulls until `done` holds for the chair's rows. */
async function onMac<T>(read: () => Promise<T>, done: (value: T) => boolean): Promise<T> {
  return poll(
    async () => {
      await seeded.account.sync();
      return read();
    },
    done,
    30_000,
  );
}

test('organizing in the browser reaches the Mac', async () => {
  const chair = seeded.ids.chair;
  await page.evaluate((id) => (location.hash = `#/c/${id}`), seeded.ids.kitchen);
  await openCard(page, 'Bent plywood chair');
  await click(page, 'Favorite', '[data-item-dock] button');
  // Pin is in the action row's More menu, and the tag input opens from the dashed "+ Tag" chip.
  await page.click('[data-item-dock] [data-more]');
  await click(page, 'Pin', '[role="menuitem"]');
  await click(page, 'Add a tag', '[data-add-chip="tag"]');
  await page.type('input[placeholder="Add a tag"]', 'oak');
  await page.keyboard.press('Enter');
  // An item's note is the compact notebook in the details column (WP-10.25, R-29).
  await page.click('[data-note-editor-section] [data-notebook-editor]');
  await page.keyboard.type('Seen in Porto');

  const row = await onMac(
    () => seeded.account.store.row('items', chair),
    (r) => r?.favorite === true && r.pin_key != null && r.body_md === 'Seen in Porto',
  );
  expect(row).toMatchObject({ favorite: true, body_md: 'Seen in Porto' });
  expect(row?.pin_key).not.toBeNull();
  const tags = await onMac(
    async () =>
      (await seeded.account.store.rowsOfItem('item_tags', chair)).filter((t) => !t.deleted_at),
    (rows) => rows.some((t) => t.tag_norm === 'oak'),
  );
  expect(tags.map((t) => t.tag_norm).sort()).toEqual(['mid century', 'oak']);

  // The browser said where the change came from: a web device.
  const devices = await stack.select('devices', { user_id: `eq.${seeded.user.id}` });
  expect(devices.map((d) => d.platform).sort()).toEqual(['mac', 'web']);
});

test('a tag added on the Mac reaches the browser', async () => {
  await seeded.account.addTag(seeded.ids.rug, 'wool');
  await seeded.account.sync();
  // The overlay closed as a person closes it: Escape until it is gone (the first one may only
  // leave the note's editor). A click on the sidebar under an open overlay is no gesture.
  for (let i = 0; i < 3 && (await page.$('[role="dialog"][aria-modal]')); i++) {
    await page.keyboard.press('Escape');
    await new Promise((r) => setTimeout(r, 300));
  }
  await waitFor(
    page,
    () => document.querySelector('[role="dialog"][aria-modal]') === null,
    undefined,
  );
  // The window takes the focus again, as when the user comes back to it: another tab, then this
  // one (real blur and focus in headless Firefox; round 2).
  const other = await page.browser().newPage();
  await other.bringToFront();
  await page.bringToFront();
  await other.close();
  await waitFor(
    page,
    () => [...document.querySelectorAll('nav a')].some((a) => a.textContent?.startsWith('wool')),
    undefined,
    30_000,
  );
  await click(page, 'wool1', 'nav a');
  await waitFor(page, (sel) => document.querySelector(sel) !== null, card('Kilim rug, faded red'));
});
