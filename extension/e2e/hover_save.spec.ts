// e2e:hover_save (WP-2.16, CAP-07, TEST-13): hover-save in Firefox over WebDriver BiDi. The site
// is turned on from the options page; Firefox's access prompt is answered with its real buttons.
// The pointer moves and clicks are trusted (BiDi input in the web page). Checks: the hovered image
// is saved with its source and exact bytes (the largest srcset candidate for a lazy image; a CSS
// background image); a small image gets no button; the page does not navigate and sees no click;
// the retry state for an image site without access, then Retry after access to all websites;
// the screenshot alternative; turning the site off (options and "Hide on this site") removes
// the buttons.
import type { Page } from 'puppeteer-core';
import { afterAll, afterEach, beforeAll, describe, expect, test } from 'vitest';
import { sha256Hex } from '../src/blob/sha256';
import { TestStack, type ScenarioUser } from '../src/sync/testing/stack';
import { answerPrompt, extensionLog, poll, settledHud, signIn } from './acquire_helpers';
import { chromeEvaluate, windowState } from './chrome';
import { grantOrigins } from './context_menu';
import { HOVER_PREFS, hoverSha, startHoverServer, type HoverServer } from './fixtures/hover_server';
import { startHarness, waitFor, type Harness } from './harness';

const HOST_ID = 'saver-hover-host';
const stack = new TestStack();
let user: ScenarioUser;
let harness: Harness;
let server: HoverServer;
let options: Page;
let page: Page;

type Row = Record<string, unknown>;

beforeAll(async () => {
  user = await stack.createUser('hover');
  server = await startHoverServer();
  harness = await startHarness({ prefs: HOVER_PREFS });
  options = await signIn(harness, user.email, user.password);
});

afterEach(async ({ task }) => {
  if (task.result?.state === 'fail' && harness) {
    console.log(await extensionLog(harness));
    console.log(JSON.stringify(server.log.slice(-8), null, 1));
  }
});

afterAll(async () => {
  await harness?.close();
  await server?.close();
  if (user) await stack.deleteUser(user.id).catch(() => undefined);
});

const pageUrl = () => server.url('shop.test', '/page/hover.html');

/** Sends a request to the event page from the options page. */
async function request<T>(message: Record<string, unknown>): Promise<T> {
  const reply = (await options.evaluate(
    (m) => browser.runtime.sendMessage(m),
    message as never,
  )) as { ok: boolean; value: T; error?: string };
  if (!reply.ok) throw new Error(reply.error);
  return reply.value;
}

const hoverSites = async () =>
  (
    await request<{ settings: { hover_save_sites: Record<string, boolean> | null } }>({
      cmd: 'state',
    })
  ).settings.hover_save_sites;

/** Presses Enter on `selector` in an extension page as a trusted key event (a user action). */
async function pressEnter(target: Page, selector: string): Promise<void> {
  // BiDi cannot activate an extension page; the browser window selects its tab instead. Tab
  // switches finish later, so wait until the page is shown and the element has the focus.
  // Two tabs can show the options page (onInstalled opens one): a hash marks this one.
  const url = await target.evaluate(() => {
    location.hash = `e2e-${Math.random().toString(36).slice(2)}`;
    return location.href;
  });
  await chromeEvaluate(
    harness.browser,
    `const tab = gBrowser.tabs.find((t) => t.linkedBrowser.currentURI.spec === ${JSON.stringify(url)});
     if (!tab) throw new Error('no tab');
     gBrowser.selectedTab = tab;
     return true;`,
  );
  await waitFor(target, () => document.visibilityState === 'visible', 0);
  await chromeEvaluate(harness.browser, 'gBrowser.selectedBrowser.focus(); return true;');
  await waitFor(
    target,
    (s) => {
      const el = document.querySelector<HTMLElement>(s)!;
      el.focus();
      return document.hasFocus() && document.activeElement === el;
    },
    selector,
  );
  await chromeEvaluate(
    harness.browser,
    `const tip = Cc['@mozilla.org/text-input-processor;1'].createInstance(Ci.nsITextInputProcessor);
     if (!tip.beginInputTransactionForTests(window)) throw new Error('no input transaction');
     const k = new KeyboardEvent('', { key: 'Enter', code: 'Enter', keyCode: 13 });
     tip.keydown(k);
     tip.keyup(k);
     return true;`,
  );
}

/** Moves the pointer to the middle of #id (scrolled into view) and waits for the next frames. */
async function hover(id: string): Promise<{ x: number; y: number }> {
  await page.bringToFront();
  const point = await page.evaluate(async (target) => {
    const el = document.getElementById(target)!;
    el.scrollIntoView({ block: 'center' });
    if (el instanceof HTMLImageElement && !(el.complete && el.naturalWidth)) {
      await new Promise((resolve) => el.addEventListener('load', resolve, { once: true }));
    }
    const r = el.getBoundingClientRect();
    return { x: Math.round(r.left + r.width / 2), y: Math.round(r.top + r.height / 2) };
  }, id);
  await page.mouse.move(point.x - 5, point.y - 5);
  await page.mouse.move(point.x, point.y, { steps: 3 });
  return point;
}

interface Box {
  phase: string;
  item: string;
  actions: string[];
  panel: string | null;
  rect: { left: number; top: number; right: number; bottom: number };
}

function boxes(): Promise<Box[]> {
  return page.evaluate((hostId) => {
    const root = document.getElementById(hostId)?.shadowRoot;
    return [...(root?.querySelectorAll<HTMLElement>('.box') ?? [])]
      .filter((b) => !b.hidden)
      .map((b) => {
        const r = b.getBoundingClientRect();
        return {
          phase: b.dataset.phase ?? '',
          item: b.dataset.item ?? '',
          actions: [...b.querySelectorAll<HTMLElement>('button[data-action]')].map(
            (x) => x.dataset.action ?? '',
          ),
          panel: b.querySelector('.panel')?.textContent ?? null,
          rect: { left: r.left, top: r.top, right: r.right, bottom: r.bottom },
        };
      });
  }, HOST_ID);
}

const rectOf = (id: string) =>
  page.evaluate((target) => {
    const r = document.getElementById(target)!.getBoundingClientRect();
    return { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
  }, id);

/** The visible button over #id, after hovering it. */
async function buttonOn(id: string): Promise<Box> {
  const point = await hover(id);
  const image = await rectOf(id);
  // The pointer keeps moving a little, as a hand does: a script that starts after the first
  // move (a page that just loaded) sees the next one.
  let tick = 0;
  const read = async () => {
    tick += 1;
    if (tick % 3 === 0) await page.mouse.move(point.x + (tick % 2 ? 1 : -1), point.y);
    return boxes();
  };
  const found = await poll(read, (list) =>
    list.some(
      (b) =>
        b.rect.left >= image.left &&
        b.rect.right <= image.right &&
        b.rect.top >= image.top &&
        b.rect.top < image.bottom,
    ),
  );
  return found.find((b) => b.rect.left >= image.left && b.rect.right <= image.right)!;
}

/** Clicks a button of the box for `item` (or the only idle box) with a trusted click. */
async function clickAction(action: string, item = ''): Promise<void> {
  const point = await page.evaluate(
    (hostId, name, id) => {
      const root = document.getElementById(hostId)?.shadowRoot;
      const box = [...(root?.querySelectorAll<HTMLElement>('.box') ?? [])].find(
        (b) => !b.hidden && (b.dataset.item ?? '') === id,
      );
      const button = box?.querySelector<HTMLElement>(`button[data-action="${name}"]`);
      if (!button) return null;
      const r = button.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    },
    HOST_ID,
    action,
    item,
  );
  if (!point) throw new Error(`no ${action} button for "${item}"`);
  await page.mouse.click(point.x, point.y);
}

/** Every phase each box showed, in order (a MutationObserver in the page). */
function recordPhases(): Promise<void> {
  return page.evaluate((hostId) => {
    const log: string[] = [];
    (window as unknown as { hoverLog: string[] }).hoverLog = log;
    const note = (b: HTMLElement) => log.push(`${b.dataset.item ?? ''}:${b.dataset.phase ?? ''}`);
    const watch = (root: ShadowRoot) =>
      new MutationObserver((records) => {
        for (const r of records) {
          if (r.type === 'attributes' && (r.target as HTMLElement).classList.contains('box')) {
            note(r.target as HTMLElement);
          }
        }
      }).observe(root, { subtree: true, attributes: true, attributeFilter: ['data-phase'] });
    const host = document.getElementById(hostId);
    if (host?.shadowRoot) watch(host.shadowRoot);
    new MutationObserver(() => {
      const h = document.getElementById(hostId);
      if (h?.shadowRoot && !h.dataset.watched) {
        h.dataset.watched = '1';
        watch(h.shadowRoot);
      }
    }).observe(document.documentElement, { childList: true });
  }, HOST_ID);
}

async function phasesOf(item: string): Promise<string[]> {
  const log = await page.evaluate(() => (window as unknown as { hoverLog: string[] }).hoverLog);
  const out: string[] = [];
  for (const entry of log.filter((e) => e.startsWith(`${item}:`))) {
    const phase = entry.slice(item.length + 1);
    if (out[out.length - 1] !== phase) out.push(phase);
  }
  return out;
}

/** Saves #id with its button; returns the item id once the button settles. */
async function saveWith(id: string, settled = 'saved'): Promise<string> {
  await buttonOn(id);
  await clickAction('save');
  const box = await poll(boxes, (list) => list.some((b) => b.item && b.phase === settled), 30_000);
  return box.find((b) => b.item && b.phase === settled)!.item;
}

/** The item on the server once its file (role `role`) has uploaded, and the file's bytes. */
async function uploaded(itemId: string, role = 'original') {
  const { item, assets } = await poll(
    async () => ({
      item: ((await stack.select('items', { id: `eq.${itemId}` })) as Row[])[0],
      assets: (await stack.select('assets', { item_id: `eq.${itemId}` })) as Row[],
    }),
    (r) => !!r.item && r.assets.some((a) => a.role === role && a.state === 'uploaded'),
  );
  const file = assets.find((a) => a.role === role)!;
  const bytes = await stack.serviceDownload(file.bucket as string, file.storage_path as string);
  return { item, file, sha: await sha256Hex(bytes) };
}

const noHost = () => page.evaluate((hostId) => !document.getElementById(hostId), HOST_ID);

describe('hover-save', () => {
  test('a site that is not on gets no button', async () => {
    page = await harness.browser.newPage();
    await page.goto(pageUrl());
    await hover('big');
    await new Promise((resolve) => setTimeout(resolve, 800));
    expect(await noHost()).toBe(true);
  });

  test('turning the site on asks Firefox for access; Deny keeps it off', async () => {
    await options.evaluate(() => {
      document.querySelector<HTMLInputElement>('#hover-site')!.value = 'shop.test';
    });
    await pressEnter(options, '#hover-add button[type="submit"]');
    const denied = await answerPrompt(harness.browser, false);
    expect(denied.shown).toBe(true);
    expect(denied.domains?.sort()).toEqual(['shop.test', 'www.shop.test']);
    await waitFor(options, () => !document.querySelector<HTMLElement>('#hover-denied')!.hidden, 0);
    expect(await options.$eval('#hover-denied', (e) => e.textContent)).toContain('shop.test');
    expect(await hoverSites()).toBeNull();

    await options.evaluate(() => {
      document.querySelector<HTMLInputElement>('#hover-site')!.value = 'https://www.shop.test/a';
    });
    await pressEnter(options, '#hover-add button[type="submit"]');
    const allowed = await answerPrompt(harness.browser, true);
    expect(allowed.shown).toBe(true);
    await poll(hoverSites, (sites) => sites?.['shop.test'] === true);
    await waitFor(options, () => document.querySelector('#hover-shop\\.test') !== null, 0);
  });

  test('the open page gets buttons on large images only', async () => {
    // The tab was open before the site was turned on: the script was injected into it.
    await recordPhases();
    const big = await buttonOn('big');
    expect(big).toMatchObject({ phase: 'idle', actions: ['save', 'hide'], panel: null });
    const image = await rectOf('big');
    expect(big.rect.top - image.top).toBeLessThan(20);
    expect(image.right - big.rect.right).toBeLessThan(20);

    // 64 × 64 px shown at 240 × 240: its natural size is below the minimum (200 px).
    await hover('small');
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(await boxes()).toEqual([]);

    expect((await buttonOn('bg')).phase).toBe('idle');
    // Natural size 160 × 100 (the 400w candidate at 160 px); the 1600w candidate counts.
    expect((await buttonOn('lazy')).phase).toBe('idle');
  });

  test('the button saves the image in a link without navigating', async () => {
    const url = await page.evaluate(() => location.href);
    const itemId = await saveWith('big');
    expect(await phasesOf(itemId)).toEqual(['saving', 'saved']);
    expect(
      await page.evaluate(() => ({
        href: location.href,
        link: (window as unknown as { linkClicks: number }).linkClicks,
        doc: (window as unknown as { docClicks: number }).docClicks,
      })),
    ).toEqual({ href: url, link: 0, doc: 0 });
    // The HUD offers the follow-ups (Add note).
    const card = await settledHud(page);
    expect(card).toMatchObject({ item: itemId, phase: 'saved', title: 'Saved' });
    expect(card.actions).toContain('add-note');

    const { item, file, sha } = await uploaded(itemId);
    expect(item).toMatchObject({
      type: 'image',
      captured_by: 'extension',
      source_url: pageUrl(),
      source_title: 'Hover fixture',
      source_domain: 'shop.test',
      cover_asset_id: file.id,
    });
    expect(file).toMatchObject({
      acquisition: 'page_local',
      sha256: hoverSha('big'),
      source_image_url: server.url('shop.test', '/img/big.png'),
      width: 640,
      height: 400,
    });
    expect(sha).toBe(hoverSha('big'));

    // Hovering it again shows Saved; the page stayed where it was.
    expect((await buttonOn('big')).phase).toBe('saved');
    expect(await page.evaluate(() => location.href)).toBe(url);
  });

  test('a lazy srcset image saves its largest candidate', async () => {
    const itemId = await saveWith('lazy');
    const { file, sha } = await uploaded(itemId);
    expect(sha).toBe(hoverSha('w1600'));
    expect(file).toMatchObject({
      source_image_url: server.url('shop.test', '/img/w1600.png'),
      width: 1600,
      height: 1000,
    });
  });

  test('a CSS background image saves its file', async () => {
    const itemId = await saveWith('bg');
    const { file, sha } = await uploaded(itemId);
    expect(sha).toBe(hoverSha('bg'));
    expect(file.source_image_url).toBe(server.url('shop.test', '/img/bg.png'));
  });

  test('an image site without access: retry state, then Retry after access to all websites', async () => {
    const itemId = await saveWith('cross', 'failed');
    const [box] = (await boxes()).filter((b) => b.item === itemId);
    expect(box.actions).toEqual(['retry', 'settings', 'close']);
    expect(box.panel).toContain("Couldn't save the image file");
    expect(box.panel).toContain('cdn.test');
    expect(box.panel).toContain('allow access to all websites');
    expect(await phasesOf(itemId)).toEqual(['saving', 'failed']);
    // The item exists with its page; there is no file and no "Saved".
    const items = await poll(
      () => stack.select('items', { id: `eq.${itemId}` }) as Promise<Row[]>,
      (rows) => rows.length === 1,
    );
    expect(items[0]).toMatchObject({ type: 'image', source_url: pageUrl() });
    expect(await stack.select('assets', { item_id: `eq.${itemId}` })).toEqual([]);

    // "Open Saver settings" shows the options page (the tab that is open already).
    await page.bringToFront();
    await clickAction('settings', itemId);
    await poll(
      async () => (await windowState(harness.browser)).selectedUrl,
      (url) => url === harness.extensionUrl('options/options.html'),
    );
    // The user allows access to all websites there (the options page's own button).
    await grantOrigins(harness.browser, harness.extensionId, ['<all_urls>']);
    await page.bringToFront();
    await clickAction('retry', itemId);
    await poll(boxes, (list) => list.some((b) => b.item === itemId && b.phase === 'saved'));
    expect(await phasesOf(itemId)).toEqual(['saving', 'failed', 'saving', 'saved']);
    const { file, sha } = await uploaded(itemId);
    expect(file.acquisition).toBe('background_fetch');
    expect(sha).toBe(hoverSha('cross'));
  });

  test('when no route works, "Save a screenshot instead" saves a labeled screenshot', async () => {
    const itemId = await saveWith('once', 'failed');
    const [box] = (await boxes()).filter((b) => b.item === itemId);
    expect(box.actions).toEqual(['retry', 'screenshot', 'close']);
    expect(box.panel).not.toContain('cdn.test');
    await clickAction('screenshot', itemId);
    await poll(boxes, (list) => list.some((b) => b.item === itemId && b.phase === 'saved'));
    const { file } = await uploaded(itemId, 'screenshot');
    expect(file).toMatchObject({
      role: 'screenshot',
      acquisition: 'screenshot',
      mime: 'image/png',
    });
  });

  test('turning the site off removes the buttons; "Hide on this site" does too', async () => {
    await request({ cmd: 'saveSettings', fields: { hover_save_sites: { 'shop.test': false } } });
    await poll(noHost, (gone) => gone);
    await hover('big');
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(await noHost()).toBe(true);

    // On again (Firefox still has the access): the open page gets its buttons back.
    await request({ cmd: 'saveSettings', fields: { hover_save_sites: { 'shop.test': true } } });
    await page.mouse.move(5, 5);
    expect((await buttonOn('big')).phase).toBe('idle');
    // A page load gets the registered content script.
    await page.reload();
    expect((await buttonOn('big')).phase).toBe('idle');
    await clickAction('hide');
    await poll(noHost, (gone) => gone);
    expect(await hoverSites()).toEqual({ 'shop.test': false });
    // The options page lists the site as off.
    await waitFor(
      options,
      () =>
        document.querySelector('label[for="hover-shop.test"]')?.textContent === 'shop.test · Off',
      0,
    );

    await page.reload();
    await hover('big');
    await new Promise((resolve) => setTimeout(resolve, 800));
    expect(await noHost()).toBe(true);
    await page.close();
  });
});
