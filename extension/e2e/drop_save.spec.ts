// e2e:drop_save (WP-10.61): drag something in to save it. Firefox gives the toolbar button no drop
// events, so the drop targets are the in-page shelf and the sidebar.
// - The sidebar: a file dropped on it is a file item with its original uploaded; an address from
//   the browser's UI (text/x-moz-url without page context) is a bookmark. The sidebar's drag
//   events are dispatched by script from another extension page (BiDi cannot script the sidebar).
// - The shelf: with access to all websites, content/drop.js runs in the page (registered by the
//   event page, injected into the open tab when the grant arrives). A real drag of the page's image
//   (WebDriver BiDi pointer actions start a native, trusted drag) shows the shelf at the right
//   edge; the page sees only its host (closed shadow root, no frame). The drop target is the
//   extension page shelf/shelf.html in a frame. WebDriver cannot end a native drag with a drop, so
//   the test sends the frame its drop with tabs.sendMessage (shelfFrameDrop, with the frame's
//   token); the frame classifies it and sends it to the event page as a real drop does. The image
//   is saved by the image routes with the page as its source, the HUD says Saved and the frame
//   says "Sent to Saver"; a file dropped on the frame is a file item. Drag events the page
//   dispatches itself are not trusted and do not show the shelf.
import type { Page } from 'puppeteer-core';
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'vitest';
import { TestStack, type ScenarioUser } from '../src/sync/testing/stack';
import {
  extensionLog,
  poll,
  recordHudPhases,
  serverItems,
  settledHud,
  signIn,
} from './acquire_helpers';
import { pressShortcut, windowState } from './chrome';
import { grantOrigins } from './context_menu';
import { ACQUIRE_PREFS, startAcquireServer, type AcquireServer } from './fixtures/acquire_server';
import { startHarness, waitFor, type Harness } from './harness';

const stack = new TestStack();
let user: ScenarioUser;
let harness: Harness;
let server: AcquireServer;
let control: Page;

type Row = Record<string, unknown>;

beforeAll(async () => {
  user = await stack.createUser('drop');
  server = await startAcquireServer();
  harness = await startHarness({ prefs: ACQUIRE_PREFS });
  control = await signIn(harness, user.email, user.password);
  await grantOrigins(harness.browser, harness.extensionId, ['<all_urls>']);
});

afterEach(async ({ task }) => {
  if (task.result?.state === 'fail' && harness) console.log(await extensionLog(harness));
});

afterAll(async () => {
  await harness?.close();
  await server?.close();
  if (user) await stack.deleteUser(user.id).catch(() => undefined);
});

const pageUrl = (name: string) => server.url('page.test', `/page/${name}.html`);

/** The shelf's phase and edge in the page, or null when it is not in the page. */
/** The shelf's phase and edge, from its host's data attributes (its shadow root is closed). */
function shelfState(page: Page) {
  return page.evaluate(() => {
    const host = document.getElementById('saver-drop-shelf');
    return host ? { phase: host.dataset.phase ?? '', edge: host.dataset.edge ?? '' } : null;
  });
}

async function openWithShelf(name: string): Promise<Page> {
  const page = await harness.browser.newPage();
  await page.goto(pageUrl(name));
  await recordHudPhases(page);
  return page;
}

describe('drop on the sidebar', () => {
  let page: Page;

  /** Opens the quick-note sidebar (Alt+Shift+N) on a page and waits for its document. */
  async function openSidebar() {
    page = await harness.browser.newPage();
    await page.goto(harness.fixtureUrl('index.html'));
    await page.bringToFront();
    await pressShortcut(harness.browser, 'Alt+Shift+N');
    await poll(
      () => windowState(harness.browser),
      (s) => s.sidebarOpen && s.sidebarUrl === harness.extensionUrl('panel/panel.html'),
    );
    await waitFor(
      control,
      () =>
        browser.extension.getViews({ type: 'sidebar' })[0]?.document.readyState === 'complete' &&
        !!browser.extension
          .getViews({ type: 'sidebar' })[0]
          ?.document.querySelector('#drop-results'),
      undefined,
    );
  }

  /** The sidebar's result lines, newest first. */
  function results(): Promise<string[]> {
    return control.evaluate(() => {
      const doc = browser.extension.getViews({ type: 'sidebar' })[0].document;
      return [...doc.querySelectorAll('#drop-results li')].map((li) => li.textContent ?? '');
    });
  }

  test('a file dropped on the sidebar is a file item with its original uploaded', async () => {
    await openSidebar();
    const shown = await control.evaluate(() => {
      const view = browser.extension.getViews({ type: 'sidebar' })[0] as Window & typeof globalThis;
      const doc = view.document;
      const dt = new view.DataTransfer();
      dt.items.add(
        new view.File(['%PDF-1.4 drop test'], 'Drop test.pdf', { type: 'application/pdf' }),
      );
      const fire = (type: string) =>
        doc.body.dispatchEvent(
          new view.DragEvent(type, { dataTransfer: dt, bubbles: true, cancelable: true }),
        );
      fire('dragenter');
      const overlay = !doc.getElementById('drop-overlay')!.hidden;
      fire('drop');
      return { overlay, after: !doc.getElementById('drop-overlay')!.hidden };
    });
    expect(shown).toEqual({ overlay: true, after: false });
    const lines = await poll(results, (r) => r.some((l) => l.startsWith('File saved')));
    expect(lines[0]).toBe('File saved: Drop test.pdf');
    const item = await poll(
      async () =>
        (
          (await stack.select('items', {
            user_id: `eq.${user.id}`,
            type: 'eq.file',
          })) as Row[]
        )[0],
      (row) => !!row,
    );
    expect(item).toMatchObject({ title: 'Drop test.pdf', captured_by: 'extension' });
    const asset = await poll(
      async () =>
        (
          (await stack.select('assets', {
            user_id: `eq.${user.id}`,
            item_id: `eq.${item.id}`,
          })) as Row[]
        )[0],
      (row) => row?.state === 'uploaded',
    );
    expect(asset).toMatchObject({
      role: 'original',
      mime: 'application/pdf',
      acquisition: 'import',
    });
  });

  test("an address from the browser's UI dropped on the sidebar is a bookmark", async () => {
    const url = server.url('page.test', '/page/cross.html?from=urlbar');
    await control.evaluate((address) => {
      const view = browser.extension.getViews({ type: 'sidebar' })[0] as Window & typeof globalThis;
      const dt = new view.DataTransfer();
      dt.setData('text/x-moz-url', `${address}\nCross page`);
      dt.setData('text/uri-list', address);
      view.document.body.dispatchEvent(
        new view.DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }),
      );
    }, url);
    const lines = await poll(results, (r) => r.some((l) => l.startsWith('Saved for later')));
    expect(lines[0]).toBe(`Saved for later: ${url}`);
    const { items } = await poll(
      () => serverItems(stack, user.id, url),
      (r) => r.items.length === 1,
    );
    expect(items[0]).toMatchObject({ type: 'bookmark', title: 'Cross page' });
    await page.close();
  });
});

/** True once the shelf's content script runs in the tab (scripting.executeScript). */
function shelfPresent(url: string): Promise<boolean> {
  return control.evaluate(async (u) => {
    const tab = (await browser.tabs.query({})).find((t) => t.url === u);
    if (tab?.id === undefined) return false;
    const [result] = await browser.scripting.executeScript({
      target: { tabId: tab.id },
      func: () => !!(globalThis as unknown as { saverDropShelf?: unknown }).saverDropShelf,
    });
    return result?.result === true;
  }, url);
}

/**
 * In the tab's content-script scope: the shelf frame's line ('label') or the token its address
 * carries ('token'). The page's own scripts cannot reach that frame (an extension page in a
 * closed shadow root); the extension's content script can.
 */
function inFrame(url: string, action: 'label' | 'token'): Promise<string | null> {
  return control.evaluate(
    async (u, name) => {
      const tab = (await browser.tabs.query({})).find((t) => t.url === u);
      if (tab?.id === undefined) return null;
      const [result] = await browser.scripting.executeScript({
        target: { tabId: tab.id },
        args: [name],
        func: (what: string) => {
          const shelf = (
            globalThis as unknown as {
              saverDropShelf?: { frame?: HTMLIFrameElement; token?: string };
            }
          ).saverDropShelf;
          if (what === 'token') return shelf?.token ?? null;
          return shelf?.frame?.contentDocument?.getElementById('label')?.textContent ?? null;
        },
      });
      return (result?.result ?? null) as string | null;
    },
    url,
    action,
  );
}

/**
 * Drops `data` (and a file) on the shelf frame. WebDriver cannot end the native drag with a drop,
 * and data a content script sets is not readable in the frame, so another extension page sends
 * the frame its drop with tabs.sendMessage (shelf.ts shelfFrameDrop, with the frame's token).
 */
async function dropOnFrame(
  url: string,
  data: Record<string, string>,
  fileName: string | null = null,
) {
  const token = await inFrame(url, 'token');
  return control.evaluate(
    async (u, t, d, name) => {
      const tab = (await browser.tabs.query({})).find((x) => x.url === u)!;
      return browser.tabs.sendMessage(tab.id!, {
        cmd: 'shelfFrameDrop',
        token: t,
        data: d,
        files: name ? [new File(['%PDF-1.4 shelf'], name, { type: 'application/pdf' })] : [],
      });
    },
    url,
    token,
    data,
    fileName,
  );
}

const frameLabel = (url: string) => inFrame(url, 'label');

describe('drop shelf in a page', () => {
  test('drag events the page dispatches itself do not show the shelf', async () => {
    const page = await openWithShelf('cross');
    await poll(
      () => shelfPresent(pageUrl('cross')),
      (present) => present,
    );
    await page.evaluate(() => {
      const dt = new DataTransfer();
      dt.setData('text/plain', 'forged');
      for (const type of ['dragenter', 'dragover']) {
        document.body.dispatchEvent(
          new DragEvent(type, { dataTransfer: dt, bubbles: true, cancelable: true }),
        );
      }
    });
    await new Promise((r) => setTimeout(r, 300));
    expect(await shelfState(page)).toBeNull();
    await page.close();
  });

  test('a real drag of an image shows the shelf frame; a drop on it saves the image and a file', async () => {
    const page = await openWithShelf('cross');
    await poll(
      () => shelfPresent(pageUrl('cross')),
      (present) => present,
    );
    const box = await page.evaluate(() => {
      const r = document.getElementById('target')!.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: innerWidth, h: innerHeight };
    });
    // A native drag: pointer down on the image, then moves across the page (never released).
    const actions: Record<string, unknown>[] = [
      { type: 'pointerMove', x: Math.round(box.x), y: Math.round(box.y) },
      { type: 'pointerDown', button: 0 },
    ];
    for (let i = 1; i <= 10; i++) {
      actions.push({
        type: 'pointerMove',
        x: Math.round(box.x + ((box.w / 2 - box.x) * i) / 10),
        y: Math.round(box.y + 5 * i),
        duration: 20,
      });
    }
    const context = (
      page.mainFrame() as unknown as {
        browsingContext: { performActions(a: unknown[]): Promise<void> };
      }
    ).browsingContext;
    await context.performActions([
      { type: 'pointer', id: 'drag', parameters: { pointerType: 'mouse' }, actions },
    ]);
    const shown = await poll(
      () => shelfState(page),
      (s) => s?.phase === 'shown',
    );
    expect(shown).toEqual({ phase: 'shown', edge: 'right' });
    // The page sees the host but not the frame or anything dropped on it.
    expect(
      await page.evaluate(() => ({
        root: document.getElementById('saver-drop-shelf')!.shadowRoot,
        frames: document.querySelectorAll('iframe').length,
      })),
    ).toEqual({ root: null, frames: 0 });
    // The frame loaded (an extension page). A drop on its document, with the data Firefox gives
    // for a dragged image that a script may set (application/x-moz-file-promise-url is Firefox's
    // own: setData refuses it), and a file in the same drop.
    await poll(
      () => frameLabel(pageUrl('cross')),
      (label) => !!label,
    );
    const image = server.url('cdn.test', '/img/cross.png');
    expect(
      await dropOnFrame(pageUrl('cross'), {
        'text/x-moz-url': `${image}\ncross.png`,
        'text/html': `<img id="target" src="${image}">`,
      }),
    ).toBe(true);
    const card = await settledHud(page, 45_000);
    expect(card).toMatchObject({ phase: 'saved', title: 'Saved' });
    expect(
      await poll(
        () => frameLabel(pageUrl('cross')),
        (l) => l === 'Sent to Saver',
      ),
    ).toBe('Sent to Saver');
    const { items, assets } = await poll(
      () => serverItems(stack, user.id, pageUrl('cross')),
      (r) =>
        r.items.length === 1 &&
        r.assets.some((a) => a.role === 'original' && a.state === 'uploaded'),
    );
    expect(items[0]).toMatchObject({
      id: card.item,
      type: 'image',
      source_url: pageUrl('cross'),
      source_domain: 'page.test',
    });
    const original = assets.find((a) => a.role === 'original') as Row;
    expect(original).toMatchObject({ source_image_url: image, mime: 'image/png' });
    expect(['background_fetch', 'page_local']).toContain(original.acquisition);
    // The trusted dragstart gave the element: its item id is the one the content script kept.
    const log = await extensionLog(harness);
    expect(log).toContain('drop_saved');
    // A file dropped on the shelf frame: read in the frame, never in the page.
    expect(await dropOnFrame(pageUrl('cross'), {}, 'Shelf file.pdf')).toBe(true);
    const file = await poll(
      async () =>
        (
          (await stack.select('items', {
            user_id: `eq.${user.id}`,
            title: 'eq.Shelf file.pdf',
          })) as Row[]
        )[0],
      (row) => !!row,
    );
    expect(file).toMatchObject({ type: 'file' });
    await page.close();
  });
});
