// "Save for reading" (READ-01, DEC-10), run by the event page for the page menu and the popup.
// A YouTube or Vimeo video page becomes a video item with a transcripts row. Any other page
// becomes an article: the item and its reading_content row first, then the Readability snapshot
// as a `snapshot` asset. Its upload releases the archive job (03). Without a snapshot (the page is
// not readerable, the script cannot run, or it is over 5 MB) the server extracts the article
// from the URL. A bookmark never becomes an article: this is the only path that makes one (P-14).
// Website previews (WP-10.12): the head and the screenshot are read first, at the user's action;
// the head fields go in with the item, the images after it (background/link_preview.ts).
import type { LinkPreviews, PageRead } from '../../background/link_preview';
import { videoItemFields } from '../../acquire/save';
import type { Account } from '../../sync/engine';
import { uuid7 } from '../../sync/hlc';
import type { Install } from '../../sync/install';
import { sourceDomain } from '../../sync/tags';
import type { NoSnapshot, ReadingCapture } from './snapshot';
import { videoSite } from './video';

export const READING_MENU_ID = 'save-for-reading';
const READING_SCRIPT = '/content/reading.js';

export interface SaveForReadingRequest {
  cmd: 'saveForReading';
  tabId: number;
}

export type NoSnapshotReason = NoSnapshot | 'no_access' | 'capture_failed';

export interface SavedForReading {
  itemId: string;
  type: 'article' | 'video';
  /** The snapshot asset; null for a video, or when the server extracts the article. */
  snapshotId: string | null;
  /** Why an article has no snapshot. */
  reason: NoSnapshotReason | null;
  bytes: number;
}

/** Thrown for a tab that is not an http or https page (or whose URL the extension cannot see). */
export const NOT_WEB_PAGE = 'not_web_page';

/** Fixed id: a second create after a restart fails and is ignored. */
export function registerReadingMenu(): void {
  browser.menus.create(
    {
      id: READING_MENU_ID,
      title: browser.i18n.getMessage('menuSaveForReading'),
      contexts: ['page'],
      documentUrlPatterns: ['http://*/*', 'https://*/*'],
    },
    () => void browser.runtime.lastError,
  );
}

/** Runs the content script in the tab. The menu click or the popup granted activeTab. */
async function capturePage(tabId: number): Promise<ReadingCapture | NoSnapshotReason> {
  try {
    await browser.scripting.executeScript({ target: { tabId }, files: [READING_SCRIPT] });
    const [injection] = await browser.scripting.executeScript({
      target: { tabId },
      func: () =>
        (globalThis as unknown as { saverReading: { capture(): unknown } }).saverReading.capture(),
    });
    const result = injection?.result as ReadingCapture | undefined;
    return result && typeof result === 'object' ? result : 'capture_failed';
  } catch {
    // about:reader, addons.mozilla.org, a PDF viewer or no permission: the save still happens.
    return 'no_access';
  }
}

/** Tag rules and the remembered collection of a new item. Inside the caller's transaction. */
async function addToDefaults(account: Account, itemId: string): Promise<void> {
  await account.applyTagRules(itemId, { kind: 'item_created' });
  const settings = await account.store.row('user_settings', account.userId);
  const collectionId = settings?.default_collection_id;
  if (typeof collectionId === 'string') {
    const collection = await account.store.row('collections', collectionId);
    if (collection && !collection.deleted_at) {
      await account.addToCollection(itemId, collectionId);
      await account.applyTagRules(itemId, { kind: 'added_to_collection', collectionId });
    }
  }
}

/** A video saved as a link: the page, its head and poster (WP-10.60, contract "LINKED video"). */
export interface VideoLink {
  itemId: string;
  /** The page URL (http or https). */
  url: string;
  /** The tab's title. */
  title: string | null;
  /** The head and tab read at the click (LinkPreviews.readPage), or null. */
  read: PageRead | null;
  /** Seconds, at most 3 decimals; null when not known. */
  duration?: number | null;
  /** A Needs attention notice that says why the file was not kept (VIDEO_NOT_SAVED). */
  notice?: { kind: string; detail: Record<string, unknown> };
}

/**
 * A linked video item in one transaction: type video with the page as its source, its head
 * fields, the transcripts row for a YouTube or Vimeo page (the server transcribes those from the
 * URL; any other page's video has no transcript source yet), tag rules, the remembered
 * collection and the notice. Then the preview job attaches the og:image poster as the cover.
 */
export async function saveVideoLink(
  account: Account,
  link: VideoLink,
  previews?: LinkPreviews,
): Promise<void> {
  const { itemId, url, read } = link;
  await account.store.transaction(async () => {
    await account.write('items', itemId, {
      title: link.title || read?.meta?.title?.slice(0, 500) || null,
      source_url: url,
      source_title: link.title || null,
      source_domain: sourceDomain(url),
      ...(read && previews ? previews.fields(read) : {}),
      ...videoItemFields(link.duration ?? null),
    });
    if (videoSite(url)) await account.write('transcripts', itemId, { state: 'queued' });
    await addToDefaults(account, itemId);
    if (link.notice) {
      await account.store.addNotice(link.notice.kind, 'items', itemId, link.notice.detail);
    }
  });
  if (read) previews?.start(account, itemId, read);
}

export async function saveForReading(
  install: Install,
  tab: browser.tabs.Tab,
  previews?: LinkPreviews,
): Promise<SavedForReading> {
  const url = tab.url;
  if (!url || !/^https?:\/\//i.test(url) || tab.id === undefined) throw new Error(NOT_WEB_PAGE);
  const type = videoSite(url) ? 'video' : 'article';
  // Before the Readability script runs. A video's preview image is its poster frame, which makes
  // a better cover than a screenshot of the player page.
  const read = previews
    ? await previews.readPage(tab.id, url, { screenshot: type === 'article' })
    : null;
  if (type === 'video') {
    const account = await install.captureTarget();
    const itemId = uuid7();
    await saveVideoLink(account, { itemId, url, title: tab.title || null, read }, previews);
    return { itemId, type, snapshotId: null, reason: null, bytes: 0 };
  }
  const captured = await capturePage(tab.id);
  const page = captured && typeof captured === 'object' ? captured : null;
  const account = await install.captureTarget();
  const itemId = uuid7();
  await account.store.transaction(async () => {
    await account.write('items', itemId, {
      type,
      title: page?.title ?? (tab.title || read?.meta?.title?.slice(0, 500) || null),
      source_url: url,
      source_title: tab.title || null,
      source_domain: sourceDomain(url),
      ...(read && previews ? previews.fields(read) : {}),
    });
    await account.write('reading_content', itemId, { state: 'link_saved' });
    await addToDefaults(account, itemId);
  });
  // attachAsset hashes the bytes before its own transaction, so it cannot join the one above.
  // The sync runs after both, so the item and its snapshot go in one push batch (03).
  let snapshotId: string | null = null;
  if (page?.html) {
    snapshotId = uuid7();
    await account.attachAsset(itemId, snapshotId, 'snapshot', new TextEncoder().encode(page.html));
  }
  if (read) previews?.start(account, itemId, read);
  const reason =
    typeof captured === 'string'
      ? captured
      : snapshotId
        ? null
        : (page?.reason ?? 'capture_failed');
  return { itemId, type, snapshotId, reason, bytes: page?.bytes ?? 0 };
}
