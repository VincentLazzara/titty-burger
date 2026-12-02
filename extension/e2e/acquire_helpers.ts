// Helpers for the image acquisition e2e tests: the optional-permission prompt (chrome scope),
// the image menu click, the HUD in the page (an open shadow root) and server polling.
import type { Browser, Page } from 'puppeteer-core';
import type { TestStack } from '../src/sync/testing/stack';
import { chromeEvaluate } from './chrome';
import { clickContextMenuItem } from './context_menu';
import { waitFor, type Harness } from './harness';

export const IMAGE_MENU_ID = 'add-to-image-board';

export interface PromptInfo {
  shown: boolean;
  header?: string;
  msgs?: string[];
  /** The hosts of a prompt for two or more domains (its message only counts them). */
  domains?: string[];
}

/**
 * Waits for Firefox's addon-webext-permissions prompt and clicks Allow or Deny in its panel, as
 * the user does (from spikes/S2/lib.ts). `shown: false` when no prompt opened in time.
 */
export function answerPrompt(browser: Browser, accept: boolean, timeoutMs = 8000) {
  return chromeEvaluate<PromptInfo>(
    browser,
    `const deadline = Date.now() + ${timeoutMs};
     let n = null;
     while (Date.now() < deadline) {
       n = PopupNotifications.getNotification('addon-webext-permissions', gBrowser.selectedBrowser);
       if (n) break;
       await new Promise((r) => setTimeout(r, 100));
     }
     if (!n) return { shown: false };
     for (let i = 0; i < 30 && PopupNotifications.panel.state !== 'open'; i++) {
       await new Promise((r) => setTimeout(r, 100));
     }
     const s = n.options.customElementOptions.strings;
     const info = {
       shown: true,
       header: s.header.replace('<>', s.addonName),
       msgs: s.msgs,
       domains: [...(s.fullDomainsList?.domainsSet ?? [])],
     };
     const el = PopupNotifications.panel.querySelector('#addon-webext-permissions-notification');
     if (PopupNotifications.panel.state === 'open' && el) {
       (${accept} ? el.button : el.secondaryButton).click();
     } else {
       (${accept} ? n.mainAction : n.secondaryActions[0]).callback();
       PopupNotifications.remove(n);
     }
     return info;`,
  );
}

/** Firefox's own setting for the network state (navigator.onLine follows it). */
export function setOffline(browser: Browser, offline: boolean) {
  return chromeEvaluate(
    browser,
    `Services.prefs.setBoolPref('network.manage-offline-status', false);
     Services.io.offline = ${offline};
     return Services.io.offline;`,
  );
}

/** Center of #target in viewport coordinates, after scrolling it into view. */
export function targetPoint(page: Page): Promise<{ x: number; y: number }> {
  return page.evaluate(() => {
    const el = document.getElementById('target')!;
    el.scrollIntoView({ block: 'center' });
    const r = el.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  });
}

/** Right-clicks #target and picks "Add to image board". */
export async function addToImageBoard(harness: Harness, page: Page): Promise<void> {
  // Scroll first: a loading="lazy" image loads only near the viewport.
  await targetPoint(page);
  await page.waitForFunction(() => {
    const img = document.getElementById('target') as HTMLImageElement | null;
    return !!img && img.complete && img.naturalWidth > 0;
  });
  await clickContextMenuItem(
    harness.browser,
    page,
    harness.extensionId,
    IMAGE_MENU_ID,
    await targetPoint(page),
  );
}

export interface HudCard {
  item: string;
  phase: string;
  screenshot: boolean;
  title: string;
  detail: string;
  actions: string[];
}

/** The HUD cards in the page, newest last. */
export function hudCards(page: Page): Promise<HudCard[]> {
  return page.evaluate(() => {
    const root = document.getElementById('saver-hud-host')?.shadowRoot;
    return [...(root?.querySelectorAll<HTMLElement>('.card') ?? [])].map((card) => ({
      item: card.dataset.item ?? '',
      phase: card.dataset.phase ?? '',
      screenshot: card.dataset.screenshot === 'true',
      title: card.querySelector('.title')?.textContent ?? '',
      detail: card.querySelector('.detail')?.textContent ?? '',
      actions: [...card.querySelectorAll<HTMLElement>('button[data-action]')].map(
        (b) => b.dataset.action ?? '',
      ),
    }));
  });
}

/** Waits until the newest HUD card leaves "Saving…" and returns every phase it showed. */
export async function settledHud(page: Page, timeoutMs = 30_000): Promise<HudCard> {
  await waitFor(
    page,
    () => {
      const cards = document
        .getElementById('saver-hud-host')
        ?.shadowRoot?.querySelectorAll('.card');
      const last = cards?.[cards.length - 1] as HTMLElement | undefined;
      return !!last && last.dataset.phase !== 'saving';
    },
    undefined,
    timeoutMs,
  );
  const cards = await hudCards(page);
  return cards[cards.length - 1];
}

/** Starts recording every phase each HUD card shows (a MutationObserver in the page). */
export function recordHudPhases(page: Page): Promise<void> {
  return page.evaluate(() => {
    const seen: Record<string, string[]> = {};
    (window as unknown as { hudPhases: Record<string, string[]> }).hudPhases = seen;
    const note = (card: HTMLElement) => {
      const list = (seen[card.dataset.item ?? ''] ??= []);
      if (card.dataset.phase && list[list.length - 1] !== card.dataset.phase) {
        list.push(card.dataset.phase);
      }
    };
    const watch = (root: ShadowRoot) => {
      root.querySelectorAll<HTMLElement>('.card').forEach(note);
      new MutationObserver(() => root.querySelectorAll<HTMLElement>('.card').forEach(note)).observe(
        root,
        { subtree: true, attributes: true, childList: true },
      );
    };
    const host = document.getElementById('saver-hud-host');
    if (host?.shadowRoot) watch(host.shadowRoot);
    new MutationObserver(() => {
      const h = document.getElementById('saver-hud-host');
      if (h?.shadowRoot && !h.dataset.watched) {
        h.dataset.watched = '1';
        watch(h.shadowRoot);
      }
    }).observe(document.documentElement, { childList: true });
  });
}

export function hudPhases(page: Page): Promise<Record<string, string[]>> {
  return page.evaluate(
    () => (window as unknown as { hudPhases: Record<string, string[]> }).hudPhases ?? {},
  );
}

/** Clicks a HUD button of the newest card with a trusted mouse click. */
export async function clickHud(page: Page, action: string): Promise<void> {
  const point = await page.evaluate((name) => {
    const cards = document.getElementById('saver-hud-host')?.shadowRoot?.querySelectorAll('.card');
    const last = cards?.[cards.length - 1];
    const button = last?.querySelector<HTMLElement>(`button[data-action="${name}"]`);
    if (!button) return null;
    const r = button.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  }, action);
  if (!point) throw new Error(`the HUD has no ${action} button`);
  await page.mouse.click(point.x, point.y);
}

/** Polls a read until `done` holds. */
export async function poll<T>(read: () => Promise<T>, done: (value: T) => boolean, ms = 30_000) {
  const deadline = Date.now() + ms;
  let value = await read();
  while (!done(value) && Date.now() < deadline) {
    await new Promise((resolve) => setTimeout(resolve, 300));
    value = await read();
  }
  if (!done(value)) throw new Error(`timed out; last value ${JSON.stringify(value)}`);
  return value;
}

type Row = Record<string, unknown>;

/** The user's items saved from `pageUrl`, and their assets, from the server. */
export async function serverItems(stack: TestStack, userId: string, pageUrl: string) {
  const items = (await stack.select('items', {
    user_id: `eq.${userId}`,
    source_url: `eq.${pageUrl}`,
  })) as Row[];
  const assets: Row[] = [];
  for (const item of items) {
    assets.push(
      ...((await stack.select('assets', {
        user_id: `eq.${userId}`,
        item_id: `eq.${item.id}`,
      })) as Row[]),
    );
  }
  return { items, assets };
}

/** Signs the dev build in with a password user from the options page. */
export async function signIn(harness: Harness, email: string, password: string): Promise<Page> {
  const options = await harness.openExtensionPage('options/options.html');
  await waitFor(options, () => document.querySelector('#dev-email') !== null, undefined);
  await options.evaluate(
    (e, p) => {
      document.querySelector<HTMLInputElement>('#dev-email')!.value = e;
      document.querySelector<HTMLInputElement>('#dev-password')!.value = p;
      document.querySelector<HTMLButtonElement>('#dev-submit')!.click();
    },
    email,
    password,
  );
  await waitFor(
    options,
    (e) => document.querySelector('#account-status')?.textContent?.includes(e) ?? false,
    email,
  );
  return options;
}

/** The last entries of the extension's diagnostic log (storage.local), for failed-test output. */
export async function extensionLog(harness: Harness, last = 60): Promise<string> {
  const page = await harness.openExtensionPage('options/options.html');
  try {
    const raw = await page.evaluate(
      async (key) => ((await browser.storage.local.get(key))[key] as string | undefined) ?? '[]',
      'saver.log',
    );
    const entries = JSON.parse(raw) as {
      t: string;
      level: string;
      area: string;
      event: string;
      fields: object;
    }[];
    return entries
      .slice(-last)
      .map((e) => `${e.t} ${e.level} ${e.area}.${e.event} ${JSON.stringify(e.fields)}`)
      .join('\n');
  } finally {
    await page.close();
  }
}
