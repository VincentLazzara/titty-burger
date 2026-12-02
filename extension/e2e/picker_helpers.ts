// Helpers for e2e:multi_image: open the picker from Firefox's real page menu, find its popup
// window, read and select tiles, and give trusted input to it. BiDi input actions do not work in
// extension pages, so a trusted click on Save is an Enter key press on the focused button through
// nsITextInputProcessor in the picker's browser window (chrome scope). Firefox counts it as a user
// action, so permissions.request opens its prompt.
import type { Browser, Page } from 'puppeteer-core';
import { chromeEvaluate } from './chrome';
import { clickContextMenuItem } from './context_menu';
import { waitFor, type Harness } from './harness';
import type { PromptInfo } from './acquire_helpers';

export const PICKER_MENU_ID = 'choose-images';

/** JS (chrome scope) that sets `win` to the browser window that shows `prefix`. */
const findWindow = (prefix: string) =>
  `let win = null;
   for (const w of Services.wm.getEnumerator('navigator:browser')) {
     if (w.gBrowser?.selectedBrowser?.currentURI?.spec.startsWith(${JSON.stringify(prefix)})) win = w;
   }
   if (!win) throw new Error('no window shows ' + ${JSON.stringify(prefix)});`;

/**
 * Right-clicks the page outside its images and picks "Choose images on this page…". Puppeteer
 * keeps the URL of an extension page at about:blank (no load events), so the new page is found by
 * comparing the page list and reading location.href.
 */
export async function openPicker(harness: Harness, page: Page): Promise<Page> {
  const prefix = harness.extensionUrl('picker/picker.html');
  const before = new Set(await harness.browser.pages());
  await page.evaluate(() => window.scrollTo(0, 0));
  await clickContextMenuItem(harness.browser, page, harness.extensionId, PICKER_MENU_ID, {
    x: 600,
    y: 12,
  });
  const deadline = Date.now() + 20_000;
  let picker: Page | undefined;
  while (!picker && Date.now() < deadline) {
    picker = (await harness.browser.pages()).find((p) => !before.has(p));
    if (!picker) await new Promise((resolve) => setTimeout(resolve, 200));
  }
  if (!picker) throw new Error('the picker window did not open');
  await waitFor(
    picker,
    (start) =>
      location.href.startsWith(start) &&
      (document.body?.dataset.ready === 'true' ||
        // A notice that ends the start (no tab, scan failed), not "Scanning" while it scans.
        !!document.querySelector('#notice:not([hidden]):not([data-key="pickerScanning"])')),
    prefix,
    30_000,
  );
  return picker;
}

/** The picker's URL (Puppeteer shows about:blank for extension pages). */
export const pickerUrl = (picker: Page) => picker.evaluate(() => location.href);

/** Presses Enter as a trusted key event on the focused element of the picker. */
export async function pressEnter(harness: Harness, picker: Page, selector: string) {
  await picker.evaluate((s) => document.querySelector<HTMLElement>(s)!.focus(), selector);
  await chromeEvaluate(
    harness.browser,
    `${findWindow(await pickerUrl(picker))}
     win.focus();
     win.gBrowser.selectedBrowser.focus();
     const tip = Cc['@mozilla.org/text-input-processor;1'].createInstance(Ci.nsITextInputProcessor);
     if (!tip.beginInputTransactionForTests(win)) throw new Error('no input transaction');
     const k = new win.KeyboardEvent('', { key: 'Enter', code: 'Enter', keyCode: 13 });
     tip.keydown(k);
     tip.keyup(k);
     return true;`,
  );
}

/** answerPrompt (acquire_helpers.ts) for the prompt of the picker's window. */
export async function answerPickerPrompt(
  browser: Browser,
  picker: Page,
  accept: boolean,
  timeoutMs = 8000,
): Promise<PromptInfo> {
  return chromeEvaluate<PromptInfo>(
    browser,
    `${findWindow(await pickerUrl(picker))}
     const deadline = Date.now() + ${timeoutMs};
     let n = null;
     while (Date.now() < deadline) {
       n = win.PopupNotifications.getNotification('addon-webext-permissions', win.gBrowser.selectedBrowser);
       if (n) break;
       await new Promise((r) => setTimeout(r, 100));
     }
     if (!n) return { shown: false };
     const panel = win.PopupNotifications.panel;
     for (let i = 0; i < 30 && panel.state !== 'open'; i++) {
       await new Promise((r) => setTimeout(r, 100));
     }
     const s = n.options.customElementOptions.strings;
     const info = {
       shown: true,
       header: s.header.replace('<>', s.addonName),
       msgs: s.msgs,
       domains: [...(s.fullDomainsList?.domainsSet ?? [])],
     };
     const el = panel.querySelector('#addon-webext-permissions-notification');
     if (panel.state === 'open' && el) {
       (${accept} ? el.button : el.secondaryButton).click();
     } else {
       (${accept} ? n.mainAction : n.secondaryActions[0]).callback();
       win.PopupNotifications.remove(n);
     }
     return info;`,
  );
}

export interface TileInfo {
  src: string;
  key: string;
  state: string;
  item: string;
  checked: boolean;
  disabled: boolean;
  meta: string;
  /** The grid shows the image (its preview loaded). */
  preview: boolean;
  title: string;
  detail: string;
  actions: string[];
}

export function tiles(picker: Page): Promise<TileInfo[]> {
  return picker.evaluate(() =>
    [...document.querySelectorAll<HTMLLIElement>('#grid li.tile')].map((li) => ({
      src: li.dataset.src ?? '',
      key: li.dataset.key ?? '',
      state: li.dataset.state ?? '',
      item: li.dataset.item ?? '',
      checked: li.querySelector<HTMLInputElement>('input')!.checked,
      disabled: li.querySelector<HTMLInputElement>('input')!.disabled,
      meta: li.querySelector('.meta')?.textContent ?? '',
      preview: (li.querySelector<HTMLImageElement>('.frame img')?.naturalWidth ?? 0) > 0,
      title: li.querySelector('.outcome .title')?.textContent ?? '',
      detail: [...li.querySelectorAll('.outcome .detail')].map((d) => d.textContent).join(' '),
      actions: [...li.querySelectorAll<HTMLElement>('.outcome button[data-action]')].map(
        (b) => b.dataset.action ?? '',
      ),
    })),
  );
}

/** The CSS selector of the tile whose page URL ends with /img/<name>.png. */
export const tileSelector = (name: string) => `#grid li.tile[data-src$="/img/${name}.png"]`;

/** Ticks the tiles of the named fixture images (the checkbox change event updates the page). */
export async function selectTiles(picker: Page, names: string[]): Promise<void> {
  for (const name of names) {
    await picker.evaluate((s) => {
      const box = document.querySelector<HTMLInputElement>(`${s} input`);
      if (!box) throw new Error(`no tile ${s}`);
      box.click();
    }, tileSelector(name));
  }
}

/** Records every state each tile shows, in the picker page (a MutationObserver). */
export function recordTileStates(picker: Page): Promise<void> {
  return picker.evaluate(() => {
    const seen: Record<string, string[]> = {};
    (window as unknown as { tileStates: Record<string, string[]> }).tileStates = seen;
    new MutationObserver((records) => {
      for (const r of records) {
        const li = r.target as HTMLElement;
        const list = (seen[li.dataset.src ?? ''] ??= []);
        if (list[list.length - 1] !== li.dataset.state) list.push(li.dataset.state ?? '');
      }
    }).observe(document.getElementById('grid')!, {
      subtree: true,
      attributes: true,
      attributeFilter: ['data-state'],
    });
  });
}

export function tileStates(picker: Page): Promise<Record<string, string[]>> {
  return picker.evaluate(
    () => (window as unknown as { tileStates: Record<string, string[]> }).tileStates,
  );
}

/** Waits until no tile is saving and returns the tiles. */
export async function settledTiles(picker: Page, timeoutMs = 45_000): Promise<TileInfo[]> {
  await waitFor(
    picker,
    () =>
      document.querySelectorAll('#grid li.tile[data-state="saving"]').length === 0 &&
      document.querySelector<HTMLButtonElement>('#select-all') !== null,
    undefined,
    timeoutMs,
  );
  return tiles(picker);
}
