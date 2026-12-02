// Hover-save in the event page (WP-2.16, CAP-07, 06). It keeps the content script registered
// for the sites that are on and that Firefox gave access to, and saves the image a page button
// asks for. A page button is not a user action for Firefox: no permission prompt and no activeTab
// (S2 B7). So route 2 has cookies only where the extension already has access, and the screenshot
// alternative needs access to all websites. The retry state says this and links to the options.
import type { HudState, ImageCapture, Pending } from '../../acquire/capture';
import {
  acquire,
  candidateUrls,
  needsHostPermission,
  originPattern,
  type Attempt,
  type Inspection,
} from '../../acquire/plan';
import { executors, serverFetch, type ClickContext } from '../../acquire/routes';
import { pendingImage, prepareImage, saveNewImage, saveWithoutImage } from '../../acquire/save';
import { errorFields, type Logger } from '../../background/log';
import type { SavedInfo } from '../hud/types';
import type { Account } from '../../sync/engine';
import type { Install } from '../../sync/install';
import {
  HOVER_CONFIG_KEY,
  enabledSites,
  minPx,
  parseConfig,
  siteOf,
  sitePatterns,
  type HoverConfig,
} from './rules';

export const HOVER_SCRIPT_ID = 'saver-hover';
const HOVER_SCRIPT = '/content/hover.js';
const ALL_SITES = '<all_urls>';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** What the page button sends: the element's image, read by the content script. */
export interface HoverImage {
  srcUrl: string;
  srcsets: string[];
  baseUrl: string;
  currentSrc: string | null;
  src: string | null;
}

export type HoverRequest =
  | ({ cmd: 'hoverSave'; itemId: string } & HoverImage)
  | { cmd: 'hoverRetry'; itemId: string }
  | { cmd: 'hoverScreenshot'; itemId: string }
  | { cmd: 'hoverHide' }
  | { cmd: 'hoverSettings' };

/** The button state after a save, Retry or screenshot. */
export interface HoverState extends HudState {
  /** The image host that the extension has no access to (route 2 could not use cookies). */
  needsAccess?: string | null;
}

const COMMANDS = new Set([
  'hoverSave',
  'hoverRetry',
  'hoverScreenshot',
  'hoverHide',
  'hoverSettings',
]);

export function isHoverRequest(message: unknown): message is HoverRequest {
  const cmd = (message as { cmd?: unknown } | null)?.cmd;
  return typeof cmd === 'string' && COMMANDS.has(cmd);
}

export interface HoverDeps {
  install(): Promise<Install>;
  log: Logger;
  images: ImageCapture;
  /** Push and upload after a local commit. */
  sync(): void;
  /** The image HUD (or the toolbar badge): its "Saved" card has the follow-ups. */
  show(tabId: number, state: HudState): Promise<boolean>;
  /** The HUD view of a saved item (destination, tags, note). */
  describe(account: Account, itemId: string): Promise<SavedInfo>;
}

type Reply<T = unknown> = { ok: true; value: T } | { ok: false; error: string };

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((s): s is string => typeof s === 'string') : [];
}

function text(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null;
}

function summarize(attempts: Attempt[]): string {
  return attempts.map((a) => `${a.step}:${a.error.split(' ')[0]}`).join(',');
}

export class HoverSave {
  private updating: Promise<void> = Promise.resolve();

  constructor(private readonly deps: HoverDeps) {}

  async handle(request: HoverRequest, sender: browser.runtime.MessageSender): Promise<Reply> {
    try {
      return { ok: true, value: await this.dispatch(request, sender) };
    } catch (error) {
      this.deps.log.log('warn', 'hover', 'request_failed', {
        cmd: request.cmd,
        ...errorFields(error),
      });
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  }

  private async dispatch(request: HoverRequest, sender: browser.runtime.MessageSender) {
    const page = await this.page(sender);
    switch (request.cmd) {
      case 'hoverSave':
        return this.save(page, request);
      case 'hoverRetry':
        return this.retry(page, request.itemId);
      case 'hoverScreenshot':
        return this.screenshot(page, request.itemId);
      case 'hoverHide':
        return this.hide(page.site);
      case 'hoverSettings':
        await browser.runtime.openOptionsPage();
        return null;
    }
  }

  /** The sender must be this extension's script in the top frame of a page where hover is on. */
  private async page(sender: browser.runtime.MessageSender) {
    const tab = sender.tab;
    const url = sender.url ?? '';
    const site = siteOf(url);
    if (sender.id !== browser.runtime.id || tab?.id === undefined || sender.frameId !== 0) {
      throw new Error('not_a_page');
    }
    if (!site || !(await this.config()).sites.includes(site)) throw new Error('hover_off');
    return { tab: tab as browser.tabs.Tab & { id: number }, url, site };
  }

  private async config(): Promise<HoverConfig> {
    return parseConfig((await browser.storage.local.get(HOVER_CONFIG_KEY))[HOVER_CONFIG_KEY]);
  }

  private async save(
    page: { tab: browser.tabs.Tab & { id: number }; url: string },
    request: Extract<HoverRequest, { cmd: 'hoverSave' }>,
  ): Promise<HoverState> {
    const itemId = String(request.itemId);
    const srcUrl = text(request.srcUrl);
    if (!UUID.test(itemId)) throw new Error('bad_item_id');
    if (!srcUrl) throw new Error('no_image_url');
    const install = await this.deps.install();
    const account = await install.captureTarget();
    if (await account.store.row('items', itemId)) throw new Error('item_exists');
    const ctx: ClickContext = {
      itemId,
      tabId: page.tab.id,
      windowId: page.tab.windowId ?? browser.windows.WINDOW_ID_CURRENT,
      frameId: 0,
      pageUrl: page.tab.url ?? page.url,
      documentUrl: page.url,
      pageTitle: page.tab.title ?? null,
      srcUrl,
    };
    const inspection: Inspection = {
      srcsets: strings(request.srcsets),
      baseUrl: text(request.baseUrl) ?? page.url,
      currentSrc: text(request.currentSrc),
      src: text(request.src),
    };
    const urls = candidateUrls(srcUrl, inspection);
    const granted = await this.hasAccess(srcUrl);
    const result = await acquire(
      urls,
      { documentUrl: ctx.documentUrl, granted },
      executors(ctx, (url) => serverFetch(account, url)),
    );
    const source = { pageUrl: ctx.pageUrl, pageTitle: ctx.pageTitle };
    if (result.ok) {
      const prepared = await prepareImage(result.bytes, result.mime);
      await saveNewImage(account, itemId, source, {
        prepared,
        role: 'original',
        acquisition: result.acquisition,
        sourceImageUrl: result.url,
      });
      this.deps.log.log('info', 'hover', 'image_saved', {
        item: itemId,
        step: result.step,
        bytes: prepared.bytes.length,
        tried: summarize(result.attempts),
      });
      this.deps.sync();
      const state: HoverState = {
        itemId,
        phase: 'saved',
        saved: await this.deps.describe(account, itemId),
      };
      void this.deps.show(ctx.tabId, state);
      return state;
    }
    const pending: Pending = { ...ctx, urls, deniedHost: null };
    await saveWithoutImage(account, itemId, source, { ...pending });
    this.deps.log.log('warn', 'hover', 'image_not_saved', {
      item: itemId,
      tried: summarize(result.attempts),
    });
    this.deps.sync();
    return this.failedState(pending);
  }

  private async failedState(pending: Pending): Promise<HoverState> {
    const allSites = await browser.permissions
      .contains({ origins: [ALL_SITES] })
      .catch(() => false);
    const blocked =
      needsHostPermission(pending.srcUrl, pending.documentUrl) &&
      !(await this.hasAccess(pending.srcUrl));
    return {
      itemId: pending.itemId,
      phase: 'failed',
      canScreenshot: pending.frameId === 0 && allSites,
      needsAccess: blocked ? new URL(pending.srcUrl).hostname : null,
    };
  }

  private async pending(tabId: number, itemId: string): Promise<Pending | null> {
    const account = await (await this.deps.install()).captureTarget();
    const pending = (await pendingImage(account, itemId)) as Pending | null;
    if (pending && pending.tabId !== tabId) throw new Error('other_tab');
    return pending;
  }

  /** Routes 1-3 again with the access the extension has now (ImageCapture.retry). */
  private async retry(page: { tab: { id: number } }, itemId: string): Promise<HoverState> {
    const pending = await this.pending(page.tab.id, itemId);
    const reply: HoverState = await this.deps.images.retry(itemId);
    if (reply.phase === 'saved') {
      void this.deps.show(page.tab.id, reply);
      return reply;
    }
    return pending ? await this.failedState(pending) : { ...reply, canScreenshot: false };
  }

  /** "Save a screenshot instead" (06 route 4), only with access to all websites. */
  private async screenshot(page: { tab: { id: number } }, itemId: string): Promise<HoverState> {
    const pending = await this.pending(page.tab.id, itemId);
    if (!pending) return this.deps.images.screenshot(itemId);
    const failed = await this.failedState(pending);
    if (!failed.canScreenshot) return failed;
    const reply: HoverState = await this.deps.images.screenshot(itemId);
    if (reply.phase === 'saved') {
      void this.deps.show(page.tab.id, reply);
      return reply;
    }
    return { ...reply, needsAccess: failed.needsAccess };
  }

  /** "Hide on this site": the site stays in the list, turned off (`hover_save_sites`). */
  private async hide(site: string): Promise<null> {
    const install = await this.deps.install();
    const account = install.active;
    if (!account) throw new Error('not signed in');
    await account.write('user_settings', account.userId, { hover_save_sites: { [site]: false } });
    this.deps.log.log('info', 'hover', 'site_hidden');
    await this.update();
    this.deps.sync();
    return null;
  }

  private async hasAccess(url: string): Promise<boolean> {
    try {
      return await browser.permissions.contains({ origins: [originPattern(url)] });
    } catch {
      return false;
    }
  }

  /**
   * Writes the hover config for content scripts and keeps the registered content script on
   * the sites that are on and that Firefox gave access to. Another device can turn a site on
   * without the grant in this Firefox; that site stays off here. Runs one at a time.
   */
  update(): Promise<void> {
    const run = this.updating.then(() =>
      this.updateOnce().catch((error) => {
        this.deps.log.log('warn', 'hover', 'update_failed', errorFields(error));
      }),
    );
    this.updating = run;
    return run;
  }

  private async updateOnce(): Promise<void> {
    const install = await this.deps.install();
    const account = install.active;
    const row = account ? await account.store.row('user_settings', account.userId) : null;
    const sites: string[] = [];
    for (const site of enabledSites(row?.hover_save_sites)) {
      const granted = await browser.permissions
        .contains({ origins: sitePatterns(site) })
        .catch(() => false);
      if (granted) sites.push(site);
    }
    const config: HoverConfig = { sites, minPx: minPx(row?.min_image_px) };
    const before = await this.config();
    if (JSON.stringify(before) !== JSON.stringify(config)) {
      await browser.storage.local.set({ [HOVER_CONFIG_KEY]: config });
    }
    await this.register(sites.flatMap(sitePatterns));
    const added = sites.filter((s) => !before.sites.includes(s));
    if (added.length) await this.injectOpenTabs(added);
  }

  private async register(matches: string[]): Promise<void> {
    const ids = [HOVER_SCRIPT_ID];
    const existing = await browser.scripting.getRegisteredContentScripts({ ids });
    if (!matches.length) {
      if (existing.length) await browser.scripting.unregisterContentScripts({ ids });
      return;
    }
    const script = {
      id: HOVER_SCRIPT_ID,
      js: [HOVER_SCRIPT],
      matches,
      runAt: 'document_idle' as const,
      allFrames: false,
      persistAcrossSessions: true,
    };
    if (!existing.length) {
      await browser.scripting.registerContentScripts([script]);
    } else if (JSON.stringify(existing[0].matches) !== JSON.stringify(matches)) {
      await browser.scripting.updateContentScripts([script]);
    }
  }

  /** Tabs that show a site that was just turned on get the script without a reload. */
  private async injectOpenTabs(sites: string[]): Promise<void> {
    const tabs = await browser.tabs
      .query({ url: sites.flatMap(sitePatterns) })
      .catch(() => [] as browser.tabs.Tab[]);
    for (const tab of tabs) {
      if (tab.id === undefined) continue;
      await browser.scripting
        .executeScript({ target: { tabId: tab.id }, files: [HOVER_SCRIPT] })
        .catch(() => undefined);
    }
  }
}
