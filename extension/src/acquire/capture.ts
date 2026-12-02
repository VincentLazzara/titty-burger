// "Add to image board" from the image menu (CAP-01, CAP-02, CAP-04): the event page acquires the
// bytes at the click, commits them with the item, and drives the HUD (content/hud). The HUD's
// Retry, "Save a screenshot instead" and Add note come back as runtime messages.
import { errorFields, type Logger } from '../background/log';
import type { SavedInfo } from '../content/hud/types';
import type { Account } from '../sync/engine';
import type { Install } from '../sync/install';
import { uuid7 } from '../sync/hlc';
import {
  acquire,
  candidateUrls,
  needsHostPermission,
  originPattern,
  permissionOrigins,
  type Attempt,
  type Inspection,
} from './plan';
import {
  enclosingPost,
  executors,
  inspect,
  screenshot,
  serverFetch,
  type ClickContext,
} from './routes';
import {
  attachImage,
  pendingImage,
  prepareImage,
  saveNewImage,
  saveWithoutImage,
  type ImageFile,
} from './save';

export type HudPhase = 'saving' | 'saved' | 'failed';

/** What the HUD shows for one save (content/hud/hud.ts). */
export interface HudState {
  itemId: string;
  phase: HudPhase;
  /** The saved file is a screenshot. */
  screenshot?: boolean;
  /** The host whose access the user denied at the click, or null. */
  deniedHost?: string | null;
  /** Hosts in Firefox's open permission prompt (phase "saving"). */
  asking?: string[];
  /** Retry can run (the click context is stored); true when not given. */
  canRetry?: boolean;
  /** "Save a screenshot instead" can run (the image is in the top frame). */
  canScreenshot?: boolean;
  /** The last screenshot attempt failed (the element is gone). */
  screenshotFailed?: boolean;
  /** Catalog keys of the title and the detail line, for saves other than an image file. */
  titleKey?: string;
  detailKey?: string;
  /** Phase "saved": destination, tags, note and listing values (WP-2.14). */
  saved?: SavedInfo;
}

/** The image submenu's destination (WP-2.14): a recent collection, or "Choose…". */
export interface ImageClickOptions {
  /** Resolves the collection after permissions.request was called (null: Inbox). */
  collection?: () => Promise<string | null>;
  /** Open the HUD's collection picker after the save. */
  choose?: boolean;
}

export type ImageRequest =
  | { cmd: 'imageRetry'; itemId: string }
  | { cmd: 'imageScreenshot'; itemId: string }
  | { cmd: 'imageNote'; itemId: string; body: string };

/** The reply to Retry and the screenshot: the HUD state to show next. */
export type ImageReply = HudState;

/** The click context, kept in the notice so Retry works after the event page restarts. */
export interface Pending extends ClickContext {
  urls: string[];
  deniedHost: string | null;
}

export interface CaptureDeps {
  install(): Promise<Install>;
  log: Logger;
  /** Push and upload after a local commit. */
  sync(): void;
  /** Shows a HUD state in the tab, or the toolbar badge where the HUD cannot run. */
  show(tabId: number, state: HudState): Promise<boolean>;
  /** The HUD view of a saved item (destination, tags, note). */
  describe(account: Account, itemId: string): Promise<SavedInfo>;
}

function summarize(attempts: Attempt[]): string {
  return attempts.map((a) => `${a.step}:${a.error.split(' ')[0]}`).join(',');
}

export class ImageCapture {
  constructor(private readonly deps: CaptureDeps) {}

  /**
   * The menus.onClicked handler. permissions.request must be its first API call: Firefox accepts
   * it only in the synchronous part of the listener (S2 C1). A granted origin resolves true with
   * no prompt (C5), so there is no permissions.contains check first.
   */
  onClick(
    info: browser.menus.OnClickData,
    tab: browser.tabs.Tab,
    options: ImageClickOptions = {},
  ): void {
    // Firefox gives an empty srcUrl for a revoked blob: image; inspect() reads it from the element.
    const srcUrl = info.srcUrl ?? '';
    const documentUrl = info.frameUrl ?? info.pageUrl ?? tab.url ?? '';
    if (tab.id === undefined) return;
    const origins = needsHostPermission(srcUrl, documentUrl)
      ? permissionOrigins(srcUrl, documentUrl)
      : [];
    const request = origins.length
      ? browser.permissions.request({ origins })
      : Promise.resolve(true);
    const ctx: ClickContext = {
      itemId: uuid7(),
      tabId: tab.id,
      windowId: tab.windowId ?? browser.windows.WINDOW_ID_CURRENT,
      frameId: info.frameId ?? 0,
      pageUrl: info.pageUrl ?? tab.url ?? documentUrl,
      documentUrl,
      pageTitle: tab.title ?? null,
      srcUrl,
    };
    this.capture(ctx, info.targetElementId, request, origins, options).catch((error) => {
      this.deps.log.log('warn', 'capture', 'image_failed', {
        item: ctx.itemId,
        ...errorFields(error),
      });
      void this.hud(ctx.tabId, {
        itemId: ctx.itemId,
        phase: 'failed',
        canRetry: false,
        canScreenshot: false,
      });
    });
  }

  /** While Firefox's prompt is open, the HUD names the hosts and says why (the prompt may not). */
  private async explainPrompt(ctx: ClickContext, origins: string[], answered: () => boolean) {
    const granted = await browser.permissions.contains({ origins }).catch(() => false);
    if (granted || answered()) return;
    const hosts = origins.map((o) => new URL(o.replace('/*', '/')).hostname);
    await this.hud(ctx.tabId, { itemId: ctx.itemId, phase: 'saving', asking: hosts });
  }

  private async capture(
    click: ClickContext,
    targetElementId: number | undefined,
    request: Promise<boolean>,
    origins: string[],
    options: ImageClickOptions = {},
  ): Promise<void> {
    const inspection = inspect(click, targetElementId);
    void this.hud(click.tabId, { itemId: click.itemId, phase: 'saving' });
    let answered = false;
    if (origins.length) void this.explainPrompt(click, origins, () => answered);
    const granted = await request.catch(() => false);
    answered = true;
    if (origins.length) void this.hud(click.tabId, { itemId: click.itemId, phase: 'saving' });
    const inspected = await inspection;
    const srcUrl = click.srcUrl || inspected?.currentSrc || inspected?.src || '';
    if (!srcUrl) throw new Error('no_image_url');
    const deniedHost = origins.length && !granted ? new URL(srcUrl).hostname : null;
    await this.save({ ...click, srcUrl }, inspected, granted, deniedHost, options, true);
  }

  /**
   * An image dropped on the in-page shelf or the sidebar (WP-10.61): routes 1-3 with the access
   * the extension has, since a drop is not a user action for permissions.request. `show`: the HUD
   * in the tab (the shelf); the sidebar shows the returned state itself. A file no route got
   * leaves the item with its page and the Retry notice, as a menu save does.
   */
  async saveDropped(
    ctx: ClickContext,
    inspected: Inspection | null,
    show: boolean,
  ): Promise<HudState> {
    if (!ctx.srcUrl) throw new Error('no_image_url');
    if (show) void this.hud(ctx.tabId, { itemId: ctx.itemId, phase: 'saving' });
    return this.save(ctx, inspected, false, null, {}, show);
  }

  /** Acquire, commit and the HUD; returns the state shown last. */
  private async save(
    ctx: ClickContext,
    inspected: Inspection | null,
    granted: boolean,
    deniedHost: string | null,
    options: ImageClickOptions,
    show: boolean,
  ): Promise<HudState> {
    const postUrl = await enclosingPost(ctx);
    const srcUrl = ctx.srcUrl;
    const urls = candidateUrls(srcUrl, inspected);
    const install = await this.deps.install();
    const account = await install.captureTarget();
    const result = await acquire(
      urls,
      { documentUrl: ctx.documentUrl, granted: granted || (await this.hasAccess(srcUrl)) },
      executors(ctx, (url) => serverFetch(account, url)),
    );
    const source = {
      pageUrl: ctx.pageUrl,
      pageTitle: ctx.pageTitle,
      postUrl,
      ...(options.collection ? { collectionId: await options.collection() } : {}),
    };
    let state: HudState;
    if (result.ok) {
      const prepared = await prepareImage(result.bytes, result.mime);
      const file: ImageFile = {
        prepared,
        role: 'original',
        acquisition: result.acquisition,
        sourceImageUrl: result.url,
      };
      await saveNewImage(account, ctx.itemId, source, file);
      this.deps.log.log('info', 'capture', 'image_saved', {
        item: ctx.itemId,
        step: result.step,
        bytes: prepared.bytes.length,
        thumbnail: prepared.thumbnail?.mime ?? 'none',
        tried: summarize(result.attempts),
      });
      const saved = await this.deps.describe(account, ctx.itemId);
      state = {
        itemId: ctx.itemId,
        phase: 'saved',
        saved: { ...saved, openPicker: options.choose === true },
      };
    } else {
      const pending: Pending = { ...ctx, urls, deniedHost };
      await saveWithoutImage(account, ctx.itemId, source, { ...pending });
      this.deps.log.log('warn', 'capture', 'image_not_saved', {
        item: ctx.itemId,
        tried: summarize(result.attempts),
      });
      state = this.failedState(pending);
    }
    if (show) await this.hud(ctx.tabId, state);
    this.deps.sync();
    return state;
  }

  private failedState(pending: Pending): HudState {
    return {
      itemId: pending.itemId,
      phase: 'failed',
      deniedHost: pending.deniedHost,
      canScreenshot: pending.frameId === 0,
    };
  }

  private async hasAccess(url: string): Promise<boolean> {
    try {
      return await browser.permissions.contains({ origins: [originPattern(url)] });
    } catch {
      return false;
    }
  }

  /** Shows a HUD state in the tab's top frame, or the toolbar badge where the HUD cannot run. */
  private hud(tabId: number, state: HudState): Promise<boolean> {
    return this.deps.show(tabId, state);
  }

  private async pending(itemId: string) {
    const install = await this.deps.install();
    const account = await install.captureTarget();
    const detail = (await pendingImage(account, itemId)) as Pending | null;
    return { account, pending: detail };
  }

  /** No open notice: the file was saved already (a second click), or the save never happened. */
  private async settled(itemId: string): Promise<ImageReply> {
    const install = await this.deps.install();
    const account = await install.captureTarget();
    const files = (await account.store.rowsOfItem('assets', itemId)).filter(
      (a) => a.role === 'original' || a.role === 'screenshot',
    );
    if (!files.length) return { itemId, phase: 'failed', canRetry: false, canScreenshot: false };
    return {
      itemId,
      phase: 'saved',
      screenshot: files.every((a) => a.role === 'screenshot'),
      saved: await this.deps.describe(account, itemId),
    };
  }

  /** HUD Retry: routes 1-3 again with the access the extension has now. */
  async retry(itemId: string): Promise<ImageReply> {
    const { account, pending } = await this.pending(itemId);
    if (!pending) return this.settled(itemId);
    const result = await acquire(
      pending.urls,
      { documentUrl: pending.documentUrl, granted: await this.hasAccess(pending.srcUrl) },
      executors(pending, (url) => serverFetch(account, url)),
    );
    if (!result.ok) {
      this.deps.log.log('warn', 'capture', 'image_retry_failed', {
        item: itemId,
        tried: summarize(result.attempts),
      });
      return this.failedState(pending);
    }
    const prepared = await prepareImage(result.bytes, result.mime);
    await attachImage(account, itemId, {
      prepared,
      role: 'original',
      acquisition: result.acquisition,
      sourceImageUrl: result.url,
    });
    this.deps.log.log('info', 'capture', 'image_saved', {
      item: itemId,
      step: result.step,
      retry: true,
    });
    this.deps.sync();
    return { itemId, phase: 'saved', saved: await this.deps.describe(account, itemId) };
  }

  /** HUD "Save a screenshot instead": role screenshot, labeled as a screenshot (06 route 4). */
  async screenshot(itemId: string): Promise<ImageReply> {
    const { account, pending } = await this.pending(itemId);
    if (!pending) return this.settled(itemId);
    let shot: Awaited<ReturnType<typeof screenshot>> = null;
    try {
      shot = await screenshot(pending);
    } catch (error) {
      this.deps.log.log('warn', 'capture', 'screenshot_failed', {
        item: itemId,
        ...errorFields(error),
      });
    }
    if (!shot)
      return { ...this.failedState(pending), canScreenshot: false, screenshotFailed: true };
    const prepared = await prepareImage(shot.png, 'image/png');
    await attachImage(account, itemId, {
      prepared,
      role: 'screenshot',
      acquisition: 'screenshot',
      sourceImageUrl: null,
    });
    this.deps.log.log('info', 'capture', 'screenshot_saved', {
      item: itemId,
      width: prepared.width,
    });
    this.deps.sync();
    return {
      itemId,
      phase: 'saved',
      screenshot: true,
      saved: await this.deps.describe(account, itemId),
    };
  }

  /** HUD Add note: the item's note (body_md through note_revisions). */
  async note(itemId: string, body: string): Promise<void> {
    if (typeof body !== 'string' || body.trim() === '') throw new Error('empty note');
    const install = await this.deps.install();
    const account = await install.captureTarget();
    if (!(await account.store.row('items', itemId))) throw new Error('unknown item');
    await account.editNote(itemId, body);
    this.deps.sync();
  }
}
