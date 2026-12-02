// Opens the quick-note sidebar (CAP-05) and leaves the page context in storage.session for the
// sidebar of that window. The shortcut grants activeTab, so the tab has its URL and title.
import type { PageContext } from './drafts';

export const QUICK_NOTE_COMMAND = 'quick-note';

export interface OpenRequest extends PageContext {
  /** Makes every open a change that an open sidebar sees. */
  at: number;
}

export const contextKey = (windowId: number) => `saver.quickNote.window.${windowId}`;

export function pageContext(tab: browser.tabs.Tab | undefined): PageContext {
  const url = tab?.url && /^https?:\/\//i.test(tab.url) ? tab.url : null;
  return { url, title: url ? tab?.title || null : null, tabId: tab?.id ?? null };
}

/** Call it synchronously in a command or menu handler: sidebarAction.open() needs that action. */
export function openQuickNote(tab: browser.tabs.Tab | undefined): Promise<void> {
  const opened = browser.sidebarAction.open();
  const recorded = (async () => {
    const target = tab ?? (await browser.tabs.query({ active: true, currentWindow: true }))[0];
    if (target?.windowId === undefined) return;
    const request: OpenRequest = { ...pageContext(target), at: Date.now() };
    await browser.storage.session.set({ [contextKey(target.windowId)]: request });
  })();
  return Promise.all([opened, recorded]).then(() => undefined);
}
