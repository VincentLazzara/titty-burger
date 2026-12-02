// The event page side of the picker (WP-2.17, CAP-08): one selected image per request, through
// the routes of 06 like a menu save. The item and its file commit in one transaction before the
// page shows "Saved". A failed image is kept as an item with the image_not_saved notice in the
// image save's Pending form, so its Retry and screenshot are ImageCapture.retry and .screenshot.
// Images of one Save click whose bytes have the same sha256 are saved once.
import { errorFields, type Logger } from '../background/log';
import type { ImageCapture, Pending } from '../acquire/capture';
import { acquire, needsHostPermission, originPattern, type Executors } from '../acquire/plan';
import { executors, serverFetch, type ClickContext } from '../acquire/routes';
import {
  pendingImage,
  prepareImage,
  saveNewImage,
  saveWithoutImage,
  type PreparedImage,
} from '../acquire/save';
import type { Account } from '../sync/engine';
import { uuid7 } from '../sync/hlc';
import type { Install } from '../sync/install';
import { outcomeOf, type PickerOutcome, type PickerPage, type PickerRequest } from './types';

/** The browser calls, so tests can replace them. */
export interface PickerBrowser {
  /** Keys the scanned element under the item id too, for the canvas copy and the screenshot. */
  alias(page: PickerPage, token: string, itemId: string): Promise<boolean>;
  hasAccess(url: string): Promise<boolean>;
  executors(ctx: ClickContext, account: Account): Executors;
  prepare(bytes: Uint8Array, mime: string): Promise<PreparedImage>;
  /** Makes the tab the visible one of its window. */
  showTab(tabId: number): Promise<void>;
}

export const firefox: PickerBrowser = {
  async alias(page, token, itemId) {
    const [injection] = await browser.scripting.executeScript({
      target: { tabId: page.tabId, frameIds: [0] },
      args: [token, itemId],
      func: (from: string, to: string) => {
        const scope = globalThis as unknown as {
          saverTargets?: Map<string, Element>;
          saverShown?: Map<string, string>;
        };
        const el = scope.saverTargets?.get(from);
        if (!el || !el.isConnected) return false;
        scope.saverTargets!.set(to, el);
        scope.saverShown!.set(to, scope.saverShown!.get(from)!);
        return true;
      },
    });
    return injection?.result === true;
  },
  async hasAccess(url) {
    try {
      return await browser.permissions.contains({ origins: [originPattern(url)] });
    } catch {
      return false;
    }
  },
  executors: (ctx, account) => executors(ctx, (url) => serverFetch(account, url)),
  prepare: (bytes, mime) => prepareImage(bytes, mime),
  async showTab(tabId) {
    const tab = await browser.tabs.get(tabId);
    if (!tab.active) await browser.tabs.update(tabId, { active: true });
  },
};

export interface PickerDeps {
  install(): Promise<Install>;
  images: Pick<ImageCapture, 'screenshot'>;
  log: Logger;
  sync(): void;
  browser?: PickerBrowser;
}

/** Batches kept for the sha256 dedupe; older ones are dropped. */
const BATCHES = 20;

export class PickerSaver {
  private readonly batches = new Map<string, Map<string, Promise<string | null>>>();
  private readonly browser: PickerBrowser;

  constructor(private readonly deps: PickerDeps) {
    this.browser = deps.browser ?? firefox;
  }

  handle(request: PickerRequest): Promise<PickerOutcome> {
    return request.cmd === 'pickerSave' ? this.save(request) : this.screenshot(request.itemId);
  }

  private batch(id: string): Map<string, Promise<string | null>> {
    let batch = this.batches.get(id);
    if (!batch) {
      batch = new Map();
      this.batches.set(id, batch);
      if (this.batches.size > BATCHES) this.batches.delete(this.batches.keys().next().value!);
    }
    return batch;
  }

  async save(request: Extract<PickerRequest, { cmd: 'pickerSave' }>): Promise<PickerOutcome> {
    const { page, image } = request;
    const itemId = uuid7();
    const onPage = await this.browser.alias(page, image.token, itemId).catch(() => false);
    const ctx: ClickContext = {
      itemId,
      tabId: page.tabId,
      windowId: page.windowId,
      frameId: 0,
      pageUrl: page.url,
      documentUrl: page.url,
      pageTitle: page.title,
      srcUrl: image.srcUrl || image.urls[0],
    };
    const account = await (await this.deps.install()).captureTarget();
    const granted = await this.browser.hasAccess(ctx.srcUrl);
    const result = await acquire(
      image.urls,
      { documentUrl: page.url, granted },
      this.browser.executors(ctx, account),
    );
    const source = { pageUrl: page.url, pageTitle: page.title, collectionId: request.collectionId };
    if (!result.ok) {
      const deniedHost =
        needsHostPermission(ctx.srcUrl, page.url) && !granted ? new URL(ctx.srcUrl).hostname : null;
      const pending: Pending = { ...ctx, urls: image.urls, deniedHost };
      await saveWithoutImage(account, itemId, source, { ...pending });
      this.deps.log.log('warn', 'picker', 'image_not_saved', {
        item: itemId,
        tried: result.attempts.map((a) => `${a.step}:${a.error.split(' ')[0]}`).join(','),
      });
      this.deps.sync();
      return {
        status: 'failed',
        itemId,
        deniedHost,
        canRetry: true,
        canScreenshot: onPage,
        screenshotFailed: false,
      };
    }
    const prepared = await this.browser.prepare(result.bytes, result.mime);
    const batch = this.batch(request.batch);
    for (let earlier = batch.get(prepared.sha256); earlier; earlier = batch.get(prepared.sha256)) {
      const sameAs = await earlier;
      if (sameAs) return { status: 'duplicate', sameAs };
    }
    let settle!: (id: string | null) => void;
    batch.set(prepared.sha256, new Promise((resolve) => (settle = resolve)));
    try {
      await saveNewImage(account, itemId, source, {
        prepared,
        role: 'original',
        acquisition: result.acquisition,
        sourceImageUrl: result.url,
      });
      settle(itemId);
    } catch (error) {
      batch.delete(prepared.sha256);
      settle(null);
      throw error;
    }
    this.deps.log.log('info', 'picker', 'image_saved', {
      item: itemId,
      step: result.step,
      bytes: prepared.bytes.length,
    });
    this.deps.sync();
    return { status: 'saved', itemId, screenshot: false };
  }

  /** The image save's screenshot, after the page's tab is the visible one again. */
  async screenshot(itemId: string): Promise<PickerOutcome> {
    const account = await (await this.deps.install()).captureTarget();
    const pending = (await pendingImage(account, itemId)) as Pending | null;
    if (pending) {
      await this.browser.showTab(pending.tabId).catch((error) => {
        this.deps.log.log('warn', 'picker', 'show_tab_failed', errorFields(error));
      });
    }
    return outcomeOf(await this.deps.images.screenshot(itemId));
  }
}
