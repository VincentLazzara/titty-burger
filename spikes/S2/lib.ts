// S2 runner helpers (throwaway): chrome-scope evaluation over the harness's BiDi connection,
// the spike's runner page, real context-menu clicks and the optional-permission prompt.
import type { Browser, Page } from 'puppeteer-core';

export const EXT_ID = 's2-spike@saver.invalid';
const WIDGET = EXT_ID.toLowerCase().replace(/[^a-z0-9_-]/g, '_');

export const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export async function waitFor<T>(fn: () => Promise<T>, ok: (v: T) => boolean, ms = 15_000): Promise<T> {
  const deadline = Date.now() + ms;
  let last: T | undefined;
  let lastError: unknown;
  while (Date.now() < deadline) {
    try {
      last = await fn();
      if (ok(last)) return last;
    } catch (e) {
      lastError = e;
    }
    await sleep(200);
  }
  throw new Error(`timed out; last=${JSON.stringify(last)} error=${String(lastError)}`);
}

interface Connection {
  send(method: string, params: unknown): Promise<{ result: any }>;
}

export class Chrome {
  #conn: Connection;
  #context: string | null = null;
  constructor(browser: Browser) {
    this.#conn = (browser as unknown as { connection: Connection }).connection;
  }
  async #ctx(): Promise<string> {
    if (this.#context) return this.#context;
    const tree = await this.#conn.send('browsingContext.getTree', { 'moz:scope': 'chrome' });
    const win = tree.result.contexts.find((c: { url: string }) => c.url.endsWith('browser.xhtml'));
    this.#context = win.context as string;
    return this.#context;
  }
  /** Evaluates an async function body in the browser window; it must return a JSON value. */
  async eval<T = any>(body: string): Promise<T> {
    const r = await this.#conn.send('script.evaluate', {
      expression: `(async () => JSON.stringify(await (async () => { ${body} })()))()`,
      target: { context: await this.#ctx() },
      awaitPromise: true,
    });
    const res = r.result;
    if (res.type === 'exception') throw new Error(`chrome eval: ${JSON.stringify(res.exceptionDetails)}`);
    return res.result.value === undefined ? (undefined as T) : (JSON.parse(res.result.value) as T);
  }
  pref(name: string) {
    return this.eval(`
      const b = Services.prefs;
      const t = b.getPrefType(${JSON.stringify(name)});
      if (t === b.PREF_INT) return b.getIntPref(${JSON.stringify(name)});
      if (t === b.PREF_BOOL) return b.getBoolPref(${JSON.stringify(name)});
      if (t === b.PREF_STRING) return b.getStringPref(${JSON.stringify(name)});
      return null;`);
  }
  /** Trusts the fixture server's self-signed certificate (what acceptInsecureCerts does). */
  acceptInsecureCerts() {
    return this.eval(`
      Cc['@mozilla.org/security/certoverride;1']
        .getService(Ci.nsICertOverrideService)
        .setDisableAllSecurityChecksAndLetAttackersInterceptMyData(true);
      return true;`);
  }
  consoleMessages(pattern: string): Promise<string[]> {
    return this.eval(`
      const re = new RegExp(${JSON.stringify(pattern)});
      return Services.console.getMessageArray().map((m) => m.message || String(m)).filter((t) => re.test(t)).slice(-5);`);
  }
  backgroundState(): Promise<string> {
    return this.eval(`return WebExtensionPolicy.getByID(${JSON.stringify(EXT_ID)}).extension.backgroundState;`);
  }
  /** The same call as about:debugging "Terminate background script". */
  async terminateBackground(): Promise<string> {
    await this.eval(
      `await WebExtensionPolicy.getByID(${JSON.stringify(EXT_ID)}).extension.terminateBackground({ ignoreDevToolsAttached: true }); return null;`,
    );
    return this.backgroundState();
  }
  /**
   * Opens the content context menu with a BiDi right-click on `selector`, then sends the
   * menu item's command event (the event a mouse click on the item sends).
   */
  async menuClick(page: Page, selector: string, itemId: string) {
    await page.bringToFront();
    await page.click(selector, { button: 'right' });
    return this.eval(`
      const menu = document.getElementById('contentAreaContextMenu');
      for (let i = 0; i < 50 && menu.state !== 'open'; i++) await new Promise((r) => setTimeout(r, 100));
      const state = menu.state;
      const item = document.getElementById(${JSON.stringify(`${WIDGET}-menuitem-_${itemId}`)});
      if (!item) {
        menu.hidePopup();
        return { state, error: 'menu item not found' };
      }
      item.doCommand();
      menu.hidePopup();
      return { state, id: item.id, inSubmenu: item.parentNode !== menu };`);
  }
  /** Waits for the optional-permission prompt, records its text, then accepts or denies it. */
  answerPrompt(accept: boolean, timeoutMs = 8000) {
    return this.eval(`
      const deadline = Date.now() + ${timeoutMs};
      let n = null;
      while (Date.now() < deadline) {
        n = PopupNotifications.getNotification('addon-webext-permissions', gBrowser.selectedBrowser);
        if (n) break;
        await new Promise((r) => setTimeout(r, 100));
      }
      if (!n) return { shown: false };
      for (let i = 0; i < 30 && PopupNotifications.panel.state !== 'open'; i++) await new Promise((r) => setTimeout(r, 100));
      const s = n.options.customElementOptions.strings;
      const info = {
        shown: true,
        header: s.header.replace('<>', s.addonName),
        msgs: s.msgs,
        acceptText: s.acceptText,
        cancelText: s.cancelText,
        panelState: PopupNotifications.panel.state,
      };
      const el = PopupNotifications.panel.querySelector('#addon-webext-permissions-notification');
      if (PopupNotifications.panel.state === 'open' && el) {
        (${accept} ? el.button : el.secondaryButton).click();
        info.via = 'panel button';
      } else {
        (${accept} ? n.mainAction : n.secondaryActions[0]).callback();
        PopupNotifications.remove(n);
        info.via = 'action callback';
      }
      return info;`);
  }
}

/** Opens an extension page by URL and waits until its document is complete. */
export async function openExtensionPage(browser: Browser, url: string): Promise<Page> {
  const page = await browser.newPage();
  void page.goto(url, { timeout: 60_000 }).catch(() => undefined);
  await waitFor(
    () => page.evaluate(() => location.href + '|' + document.readyState),
    (v) => v === `${url}|complete`,
  );
  return page;
}
