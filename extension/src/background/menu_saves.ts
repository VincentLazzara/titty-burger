// The one-shot saves of the page, link and selection menus (CAP-01, CAP-02, SHOP-01), run by the
// event page, and the HUD's follow-up requests (note, tags, collection, corrections). Each save
// commits the item and its rows in one transaction, then the HUD (or the toolbar badge) shows
// "Saved" with the destination. Item types follow 02: page = bookmark, link = link, selection =
// text (the selection is its body), Save item = product or auction. Website previews (WP-10.12):
// "Save for later" reads the head and takes the screenshot before the commit and the HUD, and
// "Save link for later" looks the link up after it (link_preview.ts). Listing saves (WP-10.58) take
// the screenshot the same way; the listing's own photo stays the cover when it has one.
import { match as matchSite } from '../adapters';
import type { HudState } from '../acquire/capture';
import { acquire, originPattern } from '../acquire/plan';
import { executors, serverFetch } from '../acquire/routes';
import { attachImage, prepareImage } from '../acquire/save';
import type { SavedForReading } from '../content/reading/save';
import { NOT_WEB_PAGE } from '../content/reading/save';
import type { HudRequest, ListingProblem, SavedInfo } from '../content/hud/types';
import type { Account } from '../sync/engine';
import { uuid7 } from '../sync/hlc';
import type { Install } from '../sync/install';
import { sourceDomain, tagNorm } from '../sync/tags';
import {
  addToDestination,
  collectionChoices,
  collectionsOf,
  moveToCollection,
} from './destination';
import type { Feedback } from './feedback';
import type { LinkPreviews } from './link_preview';
import { listingView, correctListing, itemType, readListing, writeListing } from './listing_save';
import { errorFields, type Logger } from './log';

export const NO_SELECTION = 'no_selection';
const TITLE_MAX = 500;
const TAG_MAX = 100;

export interface MenuSaveDeps {
  install(): Promise<Install>;
  log: Logger;
  sync(): void;
  feedback: Feedback;
  saveForReading(tab: browser.tabs.Tab): Promise<SavedForReading>;
  /** Website previews; without it, saves keep only the address and the title. */
  previews?: LinkPreviews;
}

export interface Saved {
  itemId: string;
  titleKey: string;
  detailKey?: string | null;
  problem?: ListingProblem | null;
}

const webUrl = (url: string | undefined | null): string | null =>
  url && /^https?:\/\//i.test(url) ? url : null;

/** A page that a site adapter reads (a lot or product page), not a generic page. */
export const isListingPage = (url: string | undefined | null): boolean => {
  const web = webUrl(url);
  return web !== null && matchSite(web) !== null;
};

/** A live product or auction item saved from `url`, if any. */
async function liveListingAt(account: Account, url: string): Promise<string | null> {
  const same = (await account.store.rows('items')).find(
    (r) =>
      (r.type === 'auction' || r.type === 'product') &&
      r.source_url === url &&
      !r.deleted_at &&
      !r.purged_at,
  );
  return same ? same.id : null;
}

const sameOrigin = (a: string, b: string | undefined | null): boolean => {
  try {
    return !!b && new URL(a).origin === new URL(b).origin;
  } catch {
    return false;
  }
};

const clip = (value: string | null | undefined, max = TITLE_MAX): string | null => {
  const v = value?.replace(/\s+/g, ' ').trim();
  return v ? v.slice(0, max) : null;
};

export class MenuSaves {
  constructor(private readonly deps: MenuSaveDeps) {}

  private account(): Promise<Account> {
    return this.deps.install().then((install) => install.captureTarget());
  }

  /** Runs one save and shows its result in the tab. Errors become a "Couldn't save" HUD. */
  private async run(
    tab: browser.tabs.Tab,
    event: string,
    save: (account: Account) => Promise<Saved>,
  ): Promise<string | null> {
    if (tab.id === undefined) return null;
    try {
      const account = await this.account();
      const saved = await save(account);
      this.deps.log.log('info', 'capture', event, { item: saved.itemId });
      this.deps.sync();
      const info = await this.describe(account, saved.itemId, saved.problem ?? null);
      await this.deps.feedback.show(tab.id, {
        itemId: saved.itemId,
        phase: 'saved',
        titleKey: saved.titleKey,
        saved: { ...info, detailKey: saved.detailKey ?? null },
      });
      return saved.itemId;
    } catch (error) {
      this.deps.log.log('warn', 'capture', `${event}_failed`, errorFields(error));
      const message = error instanceof Error ? error.message : '';
      const detailKey =
        message === NOT_WEB_PAGE
          ? 'hudNotWebPage'
          : message === NO_SELECTION
            ? 'hudNoSelection'
            : 'hudSaveFailedDetail';
      const failed: HudState = {
        itemId: uuid7(),
        phase: 'failed',
        titleKey: 'hudSaveFailed',
        detailKey,
        canRetry: false,
        canScreenshot: false,
      };
      await this.deps.feedback.show(tab.id, failed);
      return null;
    }
  }

  /** The item row with the page as its source, tag rules and the destination. */
  private async create(
    account: Account,
    itemId: string,
    fields: Record<string, unknown>,
    collectionId?: string | null,
  ): Promise<void> {
    await account.write('items', itemId, fields);
    await account.applyTagRules(itemId, { kind: 'item_created' });
    await addToDestination(account, itemId, collectionId);
  }

  /**
   * Page "Save for later": a bookmark. A live bookmark of the same address is reused, as in the
   * toolbar popup (WP-2.15), so a second click shows "Already saved for later".
   */
  saveForLater(tab: browser.tabs.Tab): Promise<string | null> {
    // A listing page saves as its listing, so the item gets the images and bids (user 2026-10-16).
    if (isListingPage(tab.url)) {
      return this.run(tab, 'listing_saved', async (account) => {
        const saved = await this.saveListing(account, tab, true);
        return {
          itemId: saved.itemId,
          titleKey: saved.created ? 'hudSavedItem' : 'hudAlreadySaved',
          problem: saved.problem,
        };
      });
    }
    return this.run(tab, 'bookmark_saved', async (account) => {
      const url = webUrl(tab.url);
      if (!url) throw new Error(NOT_WEB_PAGE);
      const sameBookmark = async () =>
        (await account.store.rows('items')).find(
          (r) => r.type === 'bookmark' && r.source_url === url && !r.deleted_at && !r.purged_at,
        );
      // Before the commit and the HUD, so the screenshot shows the page and not the HUD. A
      // bookmark that already has its preview takes no second screenshot.
      const previews = this.deps.previews;
      const known = await sameBookmark();
      const read =
        previews && !known?.preview_checked_at ? await previews.readPage(tab.id, url) : null;
      const saved = await account.store.transaction(async () => {
        const same = await sameBookmark();
        if (same) {
          const fill = !!read && !same.preview_checked_at;
          if (fill) await account.write('items', same.id, previews!.fields(read, same));
          return { itemId: same.id, titleKey: 'hudAlreadySaved', fill };
        }
        const itemId = uuid7();
        const title = clip(tab.title);
        await this.create(account, itemId, {
          type: 'bookmark',
          title: title ?? clip(read?.meta?.title),
          source_url: url,
          source_title: title,
          source_domain: sourceDomain(url),
          ...(read ? previews!.fields(read) : {}),
        });
        return { itemId, titleKey: 'hudSavedForLater', fill: !!read };
      });
      if (read && saved.fill) previews?.start(account, saved.itemId, read);
      return { itemId: saved.itemId, titleKey: saved.titleKey };
    });
  }

  /** Link "Save link for later": the link is the source (as the Mac import of a link). */
  saveLink(info: browser.menus.OnClickData, tab: browser.tabs.Tab): Promise<string | null> {
    return this.run(tab, 'link_saved', (account) =>
      this.linkItem(account, info.linkUrl, info.linkText, info.pageUrl ?? tab.url),
    );
  }

  /**
   * A link item (the menu's "Save link for later" and a dropped link, WP-10.61). A link on the
   * page's own origin can be read here (a menu click granted activeTab); any other goes to
   * link-preview, which never reads listing sites.
   */
  async linkItem(
    account: Account,
    linkUrl: string | undefined | null,
    linkText: string | undefined | null,
    pageUrl: string | undefined | null,
  ): Promise<Saved> {
    const url = webUrl(linkUrl);
    if (!url) throw new Error(NOT_WEB_PAGE);
    const itemId = uuid7();
    await account.store.transaction(async () => {
      await this.create(account, itemId, {
        type: 'link',
        title: null,
        source_url: url,
        source_title: clip(linkText),
        source_domain: sourceDomain(url),
      });
    });
    const local = sameOrigin(url, pageUrl);
    this.deps.previews?.startLink(account, itemId, url, { local });
    return { itemId, titleKey: 'hudSavedLink' };
  }

  /**
   * "Save selection": a text item whose first note revision is the selected text. The text comes
   * from the clicked frame (menus.OnClickData.selectionText can be shortened).
   */
  saveSelection(info: browser.menus.OnClickData, tab: browser.tabs.Tab): Promise<string | null> {
    return this.run(tab, 'selection_saved', async (account) => {
      const body = (await selectedText(tab, info)) ?? info.selectionText ?? '';
      return this.textItem(account, body, { url: info.pageUrl ?? tab.url, title: tab.title });
    });
  }

  /** A text item (a selection, or text dropped, WP-10.61); the page is its source when given. */
  async textItem(
    account: Account,
    body: string,
    page: { url: string | undefined | null; title: string | undefined | null } | null,
  ): Promise<Saved> {
    if (!body.trim()) throw new Error(NO_SELECTION);
    const url = webUrl(page?.url);
    const itemId = uuid7();
    await account.store.transaction(async () => {
      await account.write('items', itemId, {
        type: 'text',
        title: null,
        ...(url
          ? {
              source_url: url,
              source_title: clip(page?.title),
              source_domain: sourceDomain(url),
            }
          : {}),
      });
      await account.editNote(itemId, body);
      await account.applyTagRules(itemId, { kind: 'item_created' });
      await addToDestination(account, itemId);
    });
    return { itemId, titleKey: 'hudSavedSelection' };
  }

  /** Page "Save item": a product or auction item with the values the page gave. */
  saveItem(tab: browser.tabs.Tab): Promise<string | null> {
    return this.run(tab, 'listing_saved', async (account) => {
      const saved = await this.saveListing(account, tab, false);
      return { itemId: saved.itemId, titleKey: 'hudSavedItem', problem: saved.problem };
    });
  }

  /**
   * The toolbar popup on a listing page (user 2026-10-16): the page saves as its listing, as
   * "Save item" does, and reopening the popup reuses that item. The popup shows the result.
   */
  async saveListingFromPopup(tab: browser.tabs.Tab): Promise<{ itemId: string; created: boolean }> {
    const account = await this.account();
    const saved = await this.saveListing(account, tab, true);
    this.deps.log.log('info', 'capture', saved.created ? 'listing_saved' : 'listing_reused', {
      item: saved.itemId,
    });
    this.deps.sync();
    return { itemId: saved.itemId, created: saved.created };
  }

  /**
   * A product or auction item with the values the page gave. `reuse`: a live listing item with
   * the same address is returned instead of a second one (popup and "Save for later").
   */
  private async saveListing(
    account: Account,
    tab: browser.tabs.Tab,
    reuse: boolean,
  ): Promise<{ itemId: string; created: boolean; problem: ListingProblem | null }> {
    const url = webUrl(tab.url);
    if (!url) throw new Error(NOT_WEB_PAGE);
    const previews = this.deps.previews;
    if (reuse) {
      const same = await liveListingAt(account, url);
      if (same) {
        // An older save with no picture at all (WP-10.58) gets the screenshot now: the user is on
        // the page. One that has a picture takes no second screenshot.
        if (previews && (await previews.lacksPicture(account, same).catch(() => false))) {
          const page = await previews.readPage(tab.id, url);
          if (page.shot) previews.start(account, same, page);
        }
        return { itemId: same, created: false, problem: null };
      }
    }
    // Before the listing read, the commit and the HUD, so the screenshot shows the page (WP-10.58).
    const page = previews ? await previews.readPage(tab.id, url) : null;
    const now = new Date();
    const read = await readListing(tab, now);
    const itemId = uuid7();
    const existing = await account.store.transaction(async () => {
      if (reuse) {
        const same = await liveListingAt(account, url);
        if (same) return same;
      }
      await this.create(account, itemId, {
        type: itemType(read),
        title: clip(read.result?.title) ?? clip(tab.title),
        source_url: url,
        source_title: clip(tab.title),
        source_domain: sourceDomain(url),
        ...(page ? previews!.fields(page) : {}),
      });
      await writeListing(account, itemId, read, now);
      return null;
    });
    if (existing) return { itemId: existing, created: false, problem: null };
    this.deps.log.log('info', 'capture', 'listing_read', {
      item: itemId,
      site: read.result?.site ?? read.site,
      source: read.result?.source ?? 'none',
      problem: read.problem ?? 'none',
      missing: read.result?.missing.length ?? -1,
    });
    // The listing's photo first, so it stays the cover; the screenshot, preview and icon after it.
    // A page with no listing photo (a page saved with "Save item") gets the screenshot as its cover.
    const fill = page ? () => previews!.start(account, itemId, page) : () => undefined;
    const image = read.result?.images[0];
    if (image) void this.cover(account, itemId, tab, image).then(fill);
    else fill();
    return { itemId, created: true, problem: read.problem };
  }

  /**
   * The listing's first image as the item cover, after the save (routes 1-3 of 06 with the access
   * the extension has). A cover that cannot be read leaves the item without one: a product or
   * auction without a cover has no required asset (02), and nothing is substituted.
   */
  private async cover(account: Account, itemId: string, tab: browser.tabs.Tab, url: string) {
    try {
      const pageUrl = tab.url ?? '';
      const ctx = {
        itemId,
        tabId: tab.id!,
        windowId: tab.windowId ?? browser.windows.WINDOW_ID_CURRENT,
        frameId: 0,
        pageUrl,
        documentUrl: pageUrl,
        pageTitle: tab.title ?? null,
        srcUrl: url,
      };
      const granted = await browser.permissions
        .contains({ origins: [originPattern(url)] })
        .catch(() => false);
      const result = await acquire(
        [url],
        { documentUrl: pageUrl, granted },
        executors(ctx, (u) => serverFetch(account, u)),
      );
      if (!result.ok) {
        this.deps.log.log('info', 'capture', 'listing_cover_not_saved', {
          item: itemId,
          tried: result.attempts.map((a) => `${a.step}:${a.error.split(' ')[0]}`).join(','),
        });
        return;
      }
      const prepared = await prepareImage(result.bytes, result.mime);
      await account.store.transaction(async () => {
        const assetId = await attachImage(account, itemId, {
          prepared,
          role: 'original',
          acquisition: result.acquisition,
          sourceImageUrl: result.url,
        });
        await account.write('product_details', itemId, { gallery: [assetId] });
      });
      this.deps.log.log('info', 'capture', 'listing_cover_saved', {
        item: itemId,
        step: result.step,
      });
      this.deps.sync();
    } catch (error) {
      this.deps.log.log('warn', 'capture', 'listing_cover_failed', errorFields(error));
    }
  }

  /** Page "Save for reading" (WP-2.20): "Saved" shows after the save returned. */
  saveForReading(tab: browser.tabs.Tab): Promise<string | null> {
    return this.run(tab, 'reading_menu_saved', async () => {
      const saved = await this.deps.saveForReading(tab);
      const video = saved.type === 'video';
      return {
        itemId: saved.itemId,
        titleKey: video ? 'hudSavedVideo' : 'hudSavedForReading',
        detailKey: video ? 'hudVideoLater' : saved.snapshotId ? null : 'hudReadingFromAddress',
      };
    });
  }

  /** What the HUD shows for a saved item. */
  async describe(
    account: Account,
    itemId: string,
    problem: ListingProblem | null = null,
  ): Promise<SavedInfo> {
    const item = await account.store.row('items', itemId);
    if (!item) throw new Error('unknown item');
    const type = String(item.type);
    const tags = new Map<string, { tag: string; rule: boolean }>();
    for (const row of await account.store.rowsOfItem('item_tags', itemId)) {
      if (row.deleted_at != null) continue;
      const norm = String(row.tag_norm ?? tagNorm(String(row.tag)));
      const known = tags.get(norm);
      tags.set(norm, {
        tag: String(row.tag),
        rule: (known?.rule ?? true) && row.source === 'rule',
      });
    }
    const canNote = type !== 'text' && type !== 'note';
    return {
      type,
      collection: (await collectionsOf(account, itemId))[0] ?? null,
      tags: [...tags.values()],
      note: canNote ? ((item.body_md as string | null) ?? null) : null,
      canNote,
      listing: await listingView(account, itemId, problem),
    };
  }

  /** The HUD's requests. Each change syncs; the reply is the item's new HUD view. */
  async handle(request: HudRequest): Promise<unknown> {
    const account = await this.account();
    if (request.cmd === 'hudCollections') return collectionChoices(account);
    const itemId = request.itemId;
    if (!(await account.store.row('items', itemId))) throw new Error('unknown item');
    switch (request.cmd) {
      case 'hudNote':
        if (typeof request.body !== 'string' || !request.body.trim()) throw new Error('empty note');
        await account.editNote(itemId, request.body);
        break;
      case 'hudTag':
        await this.tag(account, itemId, request.tag, request.remove === true);
        break;
      case 'hudMove':
        await account.store.transaction(async () => {
          await moveToCollection(account, itemId, request.collectionId);
          if (request.remember) {
            await account.write('user_settings', account.userId, {
              default_collection_id: request.collectionId,
            });
          }
        });
        break;
      case 'hudCorrect':
        await correctListing(account, itemId, request.key, request.value);
        break;
    }
    this.deps.log.log('info', 'capture', request.cmd, { item: itemId });
    this.deps.sync();
    return this.describe(account, itemId);
  }

  private async tag(account: Account, itemId: string, input: string, remove: boolean) {
    if (typeof input !== 'string') throw new Error('invalid tag');
    if (remove) {
      await account.removeTag(itemId, input);
      return;
    }
    const names = input
      .split(',')
      .map((t) => t.trim().slice(0, TAG_MAX))
      .filter(Boolean);
    if (!names.length) throw new Error('empty tag');
    await account.store.transaction(async () => {
      const live = new Set(
        (await account.store.rowsOfItem('item_tags', itemId))
          .filter((r) => r.deleted_at == null)
          .map((r) => r.tag_norm),
      );
      for (const name of names) {
        const norm = tagNorm(name);
        if (!norm || live.has(norm)) continue;
        live.add(norm);
        await account.addTag(itemId, name);
      }
    });
  }
}

/** The selection of the clicked frame, with its line breaks; null when the frame cannot run it. */
async function selectedText(
  tab: browser.tabs.Tab,
  info: browser.menus.OnClickData,
): Promise<string | null> {
  try {
    const [injection] = await browser.scripting.executeScript({
      target: { tabId: tab.id!, frameIds: [info.frameId ?? 0] },
      func: () => globalThis.getSelection()?.toString() ?? '',
    });
    const text = injection?.result;
    return typeof text === 'string' && text.trim() ? text : null;
  } catch {
    return null;
  }
}
