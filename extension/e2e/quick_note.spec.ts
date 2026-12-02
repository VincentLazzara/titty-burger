// e2e:quick_note (WP-2.18, CAP-05, TEST-03): Alt+Shift+N opens the note editor in the sidebar
// beside the page, and the page stays the visible tab. Save creates one note with the page as its
// source; Cancel creates nothing, also after a restart; an unfinished draft reopens after one.
//
// The shortcut is pressed as trusted key events in the browser window (chrome.ts). The test drives
// the real sidebar document through browser.extension.getViews from an extension page in another
// tab, because BiDi cannot script the sidebar. "Restart" is runtime.reload(): it ends the event
// page and the sidebar and clears storage.session, as a browser restart does; IndexedDB stays.
import type { Page } from 'puppeteer-core';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { TestStack, type ScenarioUser } from '../src/sync/testing/stack';
import { extensionShortcuts, pressShortcut, windowState } from './chrome';
import { startHarness, waitFor, type Harness } from './harness';

const stack = new TestStack();
const SHORTCUT = 'Alt+Shift+N';
const PAGE_TITLE = 'Fixture: walnut side table';
let user: ScenarioUser;
let harness: Harness;
let control: Page;
let page: Page;
let pageUrl: string;

interface PanelView {
  title: string;
  url: string;
  text: string;
  status: string;
  saveDisabled: boolean;
}

/** What the sidebar shows; null while no sidebar document is loaded. */
function panelView(): Promise<PanelView | null> {
  return control.evaluate(() => {
    const doc = browser.extension.getViews({ type: 'sidebar' })[0]?.document;
    const editor = doc?.querySelector<HTMLTextAreaElement>('#editor');
    if (!doc || !editor || doc.readyState !== 'complete') return null;
    return {
      title: doc.querySelector('#page-title')!.textContent ?? '',
      url: doc.querySelector('#page-url')!.textContent ?? '',
      text: editor.value,
      status: doc.querySelector('#status')!.textContent ?? '',
      saveDisabled: doc.querySelector<HTMLButtonElement>('#save')!.disabled,
    };
  });
}

async function waitForPanel(check: (view: PanelView) => boolean, what: string): Promise<PanelView> {
  const deadline = Date.now() + 20_000;
  let view: PanelView | null = null;
  while (Date.now() < deadline) {
    view = await panelView().catch(() => null);
    if (view && check(view)) return view;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error(`sidebar: timed out waiting for ${what}; last view ${JSON.stringify(view)}`);
}

/** Types into the sidebar editor: the value changes and an input event fires. */
function typeInPanel(text: string, select?: [number, number]): Promise<void> {
  return control.evaluate(
    (value, range) => {
      const view = browser.extension.getViews({ type: 'sidebar' })[0];
      const editor = view.document.querySelector<HTMLTextAreaElement>('#editor')!;
      editor.value = value;
      const EventCtor = (view as unknown as { Event: typeof Event }).Event;
      editor.dispatchEvent(new EventCtor('input', { bubbles: true }));
      if (range) editor.setSelectionRange(range[0], range[1]);
    },
    text,
    select ?? null,
  );
}

function clickInPanel(selector: string): Promise<void> {
  return control.evaluate((s) => {
    const doc = browser.extension.getViews({ type: 'sidebar' })[0].document;
    doc.querySelector<HTMLButtonElement>(s)!.click();
  }, selector);
}

/** The rows of the drafts database, read from the control page. */
function storedDrafts(): Promise<{ id: string; url: string; body: string }[]> {
  return control.evaluate(
    () =>
      new Promise<{ id: string; url: string; body: string }[]>((resolve, reject) => {
        const open = indexedDB.open('saver-drafts');
        open.onerror = () => reject(open.error);
        open.onsuccess = () => {
          const db = open.result;
          if (!db.objectStoreNames.contains('drafts')) {
            db.close();
            resolve([]);
            return;
          }
          const get = db.transaction('drafts').objectStore('drafts').getAll();
          get.onsuccess = () => {
            db.close();
            resolve(get.result);
          };
          get.onerror = () => reject(get.error);
        };
      }),
  );
}

/** Note items in the active account's local database (the popup's recent list). */
async function localNotes(): Promise<{ id: string; title: string | null }[]> {
  const reply = await control.evaluate(() =>
    browser.runtime.sendMessage({ cmd: 'recent', limit: 50 }),
  );
  const items = (reply as { ok: boolean; value: { id: string; type: string; title: string }[] })
    .value;
  return items.filter((i) => i.type === 'note');
}

function serverNotes() {
  return stack.select('items', { user_id: `eq.${user.id}`, type: 'eq.note' });
}

async function poll<T>(read: () => Promise<T>, done: (value: T) => boolean, ms = 20_000) {
  const deadline = Date.now() + ms;
  let value = await read();
  while (!done(value) && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 300));
    value = await read();
  }
  return value;
}

/** The page is the selected tab and its document is visible. */
async function expectPageVisible(): Promise<void> {
  const state = await windowState(harness.browser);
  expect(state.selectedUrl).toBe(pageUrl);
  expect(await page.evaluate(() => [document.visibilityState, location.href])).toEqual([
    'visible',
    pageUrl,
  ]);
}

/** Presses the shortcut on the page and waits for the sidebar to show the note for it. */
async function openNote(): Promise<PanelView> {
  await page.bringToFront();
  await pressShortcut(harness.browser, SHORTCUT);
  const panelUrl = harness.extensionUrl('panel/panel.html');
  const deadline = Date.now() + 20_000;
  let state = await windowState(harness.browser);
  while (!(state.sidebarOpen && state.sidebarUrl === panelUrl) && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 200));
    state = await windowState(harness.browser);
  }
  expect(state).toEqual({ sidebarOpen: true, sidebarUrl: panelUrl, selectedUrl: pageUrl });
  return waitForPanel((v) => v.url === pageUrl, 'the page URL');
}

/** runtime.reload(): the event page, the sidebar and storage.session go; IndexedDB stays. */
async function restart(): Promise<void> {
  await control.evaluate(() => {
    setTimeout(() => browser.runtime.reload(), 50);
  });
  await poll(
    async () => (await windowState(harness.browser)).sidebarOpen,
    (open) => !open,
  );
  await control.close().catch(() => undefined);
  control = await harness.openExtensionPage('options/options.html');
  await waitFor(
    control,
    (email) => document.querySelector('#account-status')?.textContent?.includes(email) ?? false,
    user.email,
  );
}

beforeAll(async () => {
  user = await stack.createUser('e2e-note');
  harness = await startHarness();
  control = await harness.openExtensionPage('options/options.html');
  await waitFor(control, () => document.querySelector('#dev-email') !== null, undefined);
  await control.evaluate(
    (email, password) => {
      document.querySelector<HTMLInputElement>('#dev-email')!.value = email;
      document.querySelector<HTMLInputElement>('#dev-password')!.value = password;
      document.querySelector<HTMLButtonElement>('#dev-submit')!.click();
    },
    user.email,
    user.password,
  );
  await waitFor(
    control,
    (email) => document.querySelector('#account-status')?.textContent?.includes(email) ?? false,
    user.email,
  );
  pageUrl = harness.fixtureUrl('index.html');
  page = await harness.browser.newPage();
  await page.goto(pageUrl);
});

afterAll(async () => {
  await harness?.close();
  if (user) await stack.deleteUser(user.id).catch(() => undefined);
});

test('Alt+Shift+N opens the note beside the page; Save creates one note with the page as source', async () => {
  expect(await extensionShortcuts(harness.browser, harness.extensionId)).toContainEqual({
    modifiers: 'alt,shift',
    key: 'N',
  });
  const view = await openNote();
  expect(view).toMatchObject({ title: PAGE_TITLE, url: pageUrl, text: '', saveDisabled: true });
  await expectPageVisible();

  // The formatting bar writes Markdown: "Walnut table" becomes a heading.
  await typeInPanel('Walnut table', [0, 12]);
  await clickInPanel('[data-format="heading"]');
  await waitForPanel((v) => v.text === '# Walnut table', 'the heading');
  const body = '# Walnut table\n\n- check the legs\n- ask about delivery';
  await typeInPanel(body);
  // Every edit is kept as a draft at once.
  const drafts = await poll(storedDrafts, (rows) => rows.some((d) => d.body === body));
  expect(drafts).toMatchObject([{ url: pageUrl, body }]);

  await clickInPanel('#save');
  await waitForPanel((v) => v.status === 'Saved on this device.' && v.text === '', 'Saved');
  await expectPageVisible();
  expect(await storedDrafts()).toEqual([]);
  expect(await localNotes()).toMatchObject([{ id: drafts[0].id, title: PAGE_TITLE }]);

  const notes = await poll(serverNotes, (rows) => rows.length > 0);
  expect(notes).toHaveLength(1);
  expect(notes[0]).toMatchObject({
    id: drafts[0].id,
    type: 'note',
    captured_by: 'extension',
    source_url: pageUrl,
    source_title: PAGE_TITLE,
    source_domain: '127.0.0.1',
    body_md: body,
  });
});

test('Cancel creates nothing, also after a restart', async () => {
  await typeInPanel('A thought I do not want');
  await poll(storedDrafts, (rows) => rows.length === 1);
  await clickInPanel('#cancel');
  await waitForPanel((v) => v.text === '' && v.status.startsWith('Draft discarded'), 'Cancel');
  expect(await storedDrafts()).toEqual([]);
  await expectPageVisible();

  await restart();
  const view = await openNote();
  expect(view).toMatchObject({ title: PAGE_TITLE, text: '', status: '' });
  expect(await storedDrafts()).toEqual([]);
  expect(await localNotes()).toHaveLength(1);
  // Give a wrong push time to arrive, then check the server again.
  await control.evaluate(() => browser.runtime.sendMessage({ cmd: 'syncNow' }));
  expect(await serverNotes()).toHaveLength(1);
});

test('an unfinished draft reopens after a restart', async () => {
  await typeInPanel('Unfinished: measure the alcove');
  await poll(storedDrafts, (rows) => rows.length === 1);
  await restart();
  expect(await storedDrafts()).toMatchObject([
    { url: pageUrl, body: 'Unfinished: measure the alcove' },
  ]);

  const view = await openNote();
  expect(view).toMatchObject({
    title: PAGE_TITLE,
    text: 'Unfinished: measure the alcove',
    status: 'Your unfinished draft is open again.',
    saveDisabled: false,
  });
  await expectPageVisible();
  expect(await localNotes()).toHaveLength(1);
  await control.evaluate(() => browser.runtime.sendMessage({ cmd: 'syncNow' }));
  expect(await serverNotes()).toHaveLength(1);
});
