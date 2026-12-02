// e2e:popup_bookmark (WP-2.15, CAP-03, CAP-02): the toolbar popup.
// - Opening the popup saves the current page as a bookmark, once.
// - Reopening on the same page does not make a second item.
// - The quick note, with "Attach this page" on, becomes the bookmark's note; a tag added under
//   "More" attaches too; both reach the server. No second item is made for the note.
// - "More" shows the bookmark's own note, read-only (what the next quick note is added after).
// - The bookmark's line fits the popup: a long status gives way (an ellipsis); the page title, on
//   the row under it, shows at least 20 characters.
// - Undo removes the bookmark; the next open saves again.
// The popup opens in a tab with ?tab=<id> for the page, because a tab has no toolbar button.
import type { Page } from 'puppeteer-core';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { TestStack, type ScenarioUser } from '../src/sync/testing/stack';
import { grantOrigins } from './context_menu';
import { startHarness, waitFor, type Harness } from './harness';

const stack = new TestStack();
let user: ScenarioUser;
let harness: Harness;
let options: Page;

type Row = Record<string, unknown>;

beforeAll(async () => {
  user = await stack.createUser('popup-bookmark-e2e');
  harness = await startHarness();
  options = await harness.openExtensionPage('options/options.html');
  await waitFor(options, () => document.querySelector('#dev-email') !== null, undefined);
  await options.evaluate(
    (email, password) => {
      document.querySelector<HTMLInputElement>('#dev-email')!.value = email;
      document.querySelector<HTMLInputElement>('#dev-password')!.value = password;
      document.querySelector<HTMLButtonElement>('#dev-submit')!.click();
    },
    user.email,
    user.password,
  );
  await waitFor(
    options,
    (email) => document.querySelector('#account-status')?.textContent?.includes(email) ?? false,
    user.email,
  );
});

afterAll(async () => {
  await harness?.close();
  if (user) await stack.deleteUser(user.id).catch(() => undefined);
});

async function poll<T>(read: () => Promise<T>, done: (value: T) => boolean, ms = 30_000) {
  const deadline = Date.now() + ms;
  let value = await read();
  while (!done(value) && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 300));
    value = await read();
  }
  if (!done(value)) throw new Error(`timed out; last value ${JSON.stringify(value)}`);
  return value;
}

const bookmarks = (url: string) =>
  stack.select('items', {
    user_id: `eq.${user.id}`,
    type: 'eq.bookmark',
    source_url: `eq.${url}`,
  }) as Promise<Row[]>;

async function openPopup(url: string): Promise<Page> {
  const tabId = await options.evaluate(async (target) => {
    const tab = (await browser.tabs.query({})).find((t) => t.url === target);
    return tab!.id;
  }, url);
  return harness.openExtensionPage(`popup/popup.html?tab=${tabId}`);
}

const statusIs = (popup: Page, text: string) =>
  waitFor(
    popup,
    (expected) => document.querySelector('#bookmark-status')?.textContent === expected,
    text,
  );

test('opening saves once, reopening does not duplicate, the note attaches, Undo removes it', async () => {
  const url = harness.fixtureUrl('reading/article.html?popup=1');
  const web = await harness.browser.newPage();
  await web.goto(url);
  await grantOrigins(harness.browser, harness.extensionId, ['http://127.0.0.1/*']);

  const popup = await openPopup(url);
  await statusIs(popup, 'Saved to Inbox');
  // The quick note has the focus; the bookmark's controls are folded under "More".
  expect(
    await popup.evaluate(() => ({
      focus: document.activeElement?.id,
      folded: document.querySelector<HTMLElement>('#bookmark-actions')!.hidden,
      title: document.querySelector('#bookmark-title')?.textContent,
    })),
  ).toEqual({
    focus: 'quick-note-editor',
    folded: true,
    title: 'How to restore a walnut side table | Saver Workshop',
  });
  const [item] = await poll(
    () => bookmarks(url),
    (rows) => rows.length === 1,
  );
  expect(item).toMatchObject({
    type: 'bookmark',
    captured_by: 'extension',
    title: 'How to restore a walnut side table | Saver Workshop',
    source_domain: '127.0.0.1',
    deleted_at: null,
  });
  // Recent saves lists the bookmark.
  await waitFor(
    popup,
    () => document.querySelector('#recent .title')?.textContent?.includes('walnut') ?? false,
    undefined,
  );

  await popup.evaluate(() => {
    const editor = document.querySelector<HTMLTextAreaElement>('#quick-note-editor')!;
    editor.value = 'check the legs';
    editor.dispatchEvent(new Event('input', { bubbles: true }));
    document.querySelector<HTMLButtonElement>('#quick-note-save')!.click();
  });
  await waitFor(
    popup,
    () =>
      document.querySelector('#quick-note-status')?.textContent === 'Note added to the bookmark.',
    undefined,
  );
  await popup.evaluate(() => {
    document.querySelector<HTMLButtonElement>('#bookmark-more')!.click();
    document.querySelector<HTMLInputElement>('#bookmark-tag')!.value = 'Furniture';
    document.querySelector<HTMLButtonElement>('#bookmark-tag-add')!.click();
  });
  await waitFor(
    popup,
    () => document.querySelector('#bookmark-tags')?.textContent === 'Furniture',
    undefined,
  );
  await poll(
    () => stack.select('note_revisions', { item_id: `eq.${item.id}` }) as Promise<Row[]>,
    (rows) => rows.some((r) => r.body_md === 'check the legs'),
  );
  await poll(
    () => stack.select('item_tags', { item_id: `eq.${item.id}` }) as Promise<Row[]>,
    (rows) => rows.some((r) => r.tag === 'Furniture'),
  );
  // The note went on the bookmark: no note item for the page.
  expect(
    await stack.select('items', {
      user_id: `eq.${user.id}`,
      type: 'eq.note',
      source_url: `eq.${url}`,
    }),
  ).toEqual([]);
  await popup.close();

  const again = await openPopup(url);
  await statusIs(again, 'Already saved');
  expect(await bookmarks(url)).toHaveLength(1);
  // "More" stays as it was left (open), in this browser.
  expect(
    await again.evaluate(() => ({
      expanded: document.querySelector('#bookmark-more')!.getAttribute('aria-expanded'),
      folded: document.querySelector<HTMLElement>('#bookmark-actions')!.hidden,
    })),
  ).toEqual({ expanded: 'true', folded: false });
  // The bookmark's own note, under "More", read-only.
  await waitFor(
    again,
    () => document.querySelector('#bookmark-note')?.textContent === 'check the legs',
    undefined,
  );
  expect(
    await again.evaluate(() => ({
      shown: !document.querySelector<HTMLElement>('#bookmark-note-block')!.hidden,
      editable: document
        .querySelector('#bookmark-note')!
        .matches('input, textarea, [contenteditable]'),
    })),
  ).toEqual({ shown: true, editable: false });
  // A long status does not push the line wider than the popup; the title shows 20 characters.
  const line = await again.evaluate(() => {
    const status = document.querySelector<HTMLElement>('#bookmark-status')!;
    status.textContent = 'Saved to My very long collection name for walnut furniture restorations';
    const row = document.querySelector<HTMLElement>('.bookmark-line')!;
    const title = document.querySelector<HTMLElement>('#bookmark-title')!;
    const text = title.firstChild as Text;
    const range = document.createRange();
    range.setStart(text, 0);
    range.setEnd(text, 20);
    const more = document.querySelector<HTMLElement>('#bookmark-more')!.getBoundingClientRect();
    return {
      overflow: row.scrollWidth - row.clientWidth,
      moreInside: more.right <= row.getBoundingClientRect().right + 0.5,
      statusClipped: status.scrollWidth > status.clientWidth,
      titleRoom: title.clientWidth - range.getBoundingClientRect().width,
    };
  });
  expect(line.overflow).toBeLessThanOrEqual(0);
  expect(line.moreInside).toBe(true);
  expect(line.statusClipped).toBe(true);
  expect(line.titleRoom).toBeGreaterThanOrEqual(0);

  await again.evaluate(() => document.querySelector<HTMLButtonElement>('#bookmark-undo')!.click());
  await statusIs(again, 'Removed. The bookmark is in Trash.');
  expect(
    await again.evaluate(
      () => getComputedStyle(document.querySelector<HTMLElement>('#bookmark-more')!).display,
    ),
  ).toBe('none');
  await poll(
    () => bookmarks(url),
    (rows) => rows.length === 1 && rows[0].deleted_at !== null,
  );
  await again.close();

  const third = await openPopup(url);
  await statusIs(third, 'Saved to Inbox');
  await poll(
    () => bookmarks(url),
    (rows) => rows.filter((r) => r.deleted_at === null).length === 1 && rows.length === 2,
  );
  await third.close();
  await web.close();
});
