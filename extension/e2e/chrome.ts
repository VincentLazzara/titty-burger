// The browser window itself (chrome scope) over WebDriver BiDi. With
// MOZ_REMOTE_ALLOW_SYSTEM_ACCESS=1 (the harness sets it), Firefox lists and scripts
// chrome://browser/content/browser.xhtml through browsingContext.getTree({"moz:scope": "chrome"}).
// Tests use it for what a web page cannot do: press an extension's keyboard shortcut as trusted key
// events, and look at the sidebar and the selected tab.
import type { Browser } from 'puppeteer-core';

interface BidiConnection {
  send(method: string, params: object): Promise<{ result: Record<string, unknown> }>;
}

interface ContextInfo {
  context: string;
  url: string;
}

function connection(browser: Browser): BidiConnection {
  const c = (browser as unknown as { connection?: BidiConnection }).connection;
  if (!c) throw new Error('chrome scope needs a WebDriver BiDi session');
  return c;
}

/** Runs `body` (a function body; it may `await` and `return` JSON values) in the browser window. */
export async function chromeEvaluate<T>(browser: Browser, body: string): Promise<T> {
  const conn = connection(browser);
  const tree = await conn.send('browsingContext.getTree', { 'moz:scope': 'chrome' });
  const top = (tree.result.contexts as ContextInfo[]).find(
    (c) => c.url === 'chrome://browser/content/browser.xhtml',
  );
  if (!top) throw new Error('no browser window in chrome scope');
  const { result } = await conn.send('script.evaluate', {
    expression: `(async () => { ${body} })().then((value) => JSON.stringify(value ?? null))`,
    target: { context: top.context },
    awaitPromise: true,
  });
  if (result.type === 'exception') {
    const details = result.exceptionDetails as { text?: string } | undefined;
    throw new Error(`chrome evaluate failed: ${details?.text ?? JSON.stringify(result)}`);
  }
  return JSON.parse((result.result as { value: string }).value) as T;
}

const MODIFIERS: Record<string, { key: string; code: string; keyCode: number }> = {
  Alt: { key: 'Alt', code: 'AltLeft', keyCode: 18 },
  Shift: { key: 'Shift', code: 'ShiftLeft', keyCode: 16 },
  Ctrl: { key: 'Control', code: 'ControlLeft', keyCode: 17 },
  Command: { key: 'Meta', code: 'MetaLeft', keyCode: 224 },
};

/**
 * Presses a shortcut such as "Alt+Shift+N" as trusted key events (nsITextInputProcessor) in the
 * browser window. The focused element gets them, as with a real key press.
 */
export async function pressShortcut(browser: Browser, shortcut: string): Promise<void> {
  const parts = shortcut.split('+');
  const letter = parts.pop()!;
  if (!/^[A-Z0-9]$/.test(letter)) throw new Error(`unsupported key ${letter}`);
  const modifiers = parts.map((m) => {
    if (!MODIFIERS[m]) throw new Error(`unsupported modifier ${m}`);
    return MODIFIERS[m];
  });
  const key = {
    key: letter,
    code: /\d/.test(letter) ? `Digit${letter}` : `Key${letter}`,
    keyCode: letter.charCodeAt(0),
  };
  await chromeEvaluate(
    browser,
    `const tip = Cc['@mozilla.org/text-input-processor;1'].createInstance(Ci.nsITextInputProcessor);
     if (!tip.beginInputTransactionForTests(window)) throw new Error('no input transaction');
     const mods = ${JSON.stringify(modifiers)};
     for (const m of mods) tip.keydown(new KeyboardEvent('', m));
     const k = new KeyboardEvent('', ${JSON.stringify(key)});
     tip.keydown(k);
     tip.keyup(k);
     for (const m of mods.reverse()) tip.keyup(new KeyboardEvent('', m));`,
  );
}

/** The `<key>` elements Firefox made for an extension's commands: modifiers and key. */
export function extensionShortcuts(
  browser: Browser,
  extensionId: string,
): Promise<{ modifiers: string; key: string }[]> {
  const widgetId = extensionId.toLowerCase().replace(/[^a-z0-9_-]/g, '_');
  return chromeEvaluate(
    browser,
    `return [...document.querySelectorAll('#ext-keyset-id-${widgetId} key')].map((k) => ({
       modifiers: k.getAttribute('modifiers'), key: k.getAttribute('key') }));`,
  );
}

export interface WindowState {
  sidebarOpen: boolean;
  /** The document in the extension sidebar, or null. */
  sidebarUrl: string | null;
  /** The URL of the selected tab. */
  selectedUrl: string;
}

export function windowState(browser: Browser): Promise<WindowState> {
  return chromeEvaluate(
    browser,
    `const box = document.getElementById('sidebar-box');
     const panel = document.getElementById('sidebar')?.contentDocument
       ?.getElementById('webext-panels-browser');
     return {
       sidebarOpen: !!box && !box.hidden,
       sidebarUrl: panel?.currentURI?.spec ?? null,
       selectedUrl: gBrowser.selectedBrowser.currentURI.spec,
     };`,
  );
}
