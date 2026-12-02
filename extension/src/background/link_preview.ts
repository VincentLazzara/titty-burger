// Website previews (WP-10.12, LIB-15, CAP-03; ADR-0013 §2), run by the event page. A page save
// (popup bookmark, "Save for later", "Save for reading") reads the page head in the tab and takes
// a screenshot of the visible tab at the user's action (activeTab), before the save commits and
// before the HUD shows. The item is created with the head fields at once. After the commit a job
// fills what the page lacks from its homepage and web manifest, then attaches the screenshot,
// the preview image and the site icon (roles screenshot, preview, icon; cover = screenshot, else
// preview). "Save link for later" cannot read another origin, so it asks the link-preview Edge
// Function, unless the extension may read the link's host. Old bookmarks and links on hosts the
// extension may already read are filled a few at a time on the sync alarm. A failure at any step
// is logged and never blocks or undoes the save.
import { acquire, looksPublic, originPattern, type Executors, type Fetched } from '../acquire/plan';
import { executors, leftPublic, readCapped, serverFetch } from '../acquire/routes';
import {
  assetRow,
  eventPageCanvas,
  prepareImage,
  putAsset,
  writeCover,
  type PreparedFile,
  type PreparedImage,
  type StoredFile,
} from '../acquire/save';
import type { AssetRole } from '../blob/blobstore';
import type { CanvasBackend } from '../blob/thumbnail';
import {
  headDocument,
  parseManifest,
  parsePageMeta,
  readPageHead,
  type Manifest,
  type PageHead,
  type PageIcon,
  type PageMeta,
} from '../content/page_meta';
import { UNASSIGNED } from '../sync/db';
import type { Account } from '../sync/engine';
import { uuid7 } from '../sync/hlc';
import { errorFields, type Logger } from './log';
import { readScreenshotOption } from './screenshot_option';

/** The longest wait for the head before the save goes on without it. */
export const HEAD_TIMEOUT_MS = 1_500;
export const CAPTURE_TIMEOUT_MS = 3_000;
/** The stored screenshot is at most this wide (ADR-0013 §2). */
export const SCREENSHOT_MAX_WIDTH = 1600;
export const SCREENSHOT_QUALITY = 0.85;
/** Old saves filled on one alarm. */
export const BACKFILL_PER_RUN = 3;
/**
 * Items the backfill looks at on one alarm, newest first, to find BACKFILL_PER_RUN on granted
 * hosts. Items on hosts known not to be granted are passed over, so older ones get their turn.
 */
const BACKFILL_SCAN = 60;
/** Page reads that failed on the network before the backfill marks the item checked anyway. */
export const BACKFILL_TRIES = 3;
/** The wait after the first failed read; it doubles after each further one. */
export const BACKFILL_RETRY_MS = 60 * 60_000;
/** This device's failed backfill reads by item id (account state, not synced). */
const BACKFILL_RETRIES_KEY = 'preview_backfill_retries';
/**
 * Origins this device found it may not read, with the host permissions they were found under
 * (account state, not synced): a host is asked about once until the permissions change.
 */
const BACKFILL_UNGRANTED_KEY = 'preview_backfill_ungranted';
const BACKFILL_TYPES = new Set(['bookmark', 'link', 'article', 'video']);
export const HTML_MAX_BYTES = 2 * 1024 * 1024;
export const MANIFEST_MAX_BYTES = 256 * 1024;
export const PREVIEW_MAX_BYTES = 10 * 1024 * 1024;
export const ICON_MAX_BYTES = 1024 * 1024;
export const RESOURCE_TIMEOUT_MS = 10_000;
/** The wait for link-preview: above the server's 30 s deadline for the whole request, Storage
 * writes included (supabase/functions/link-preview/handler.ts DEADLINE_MS). A reply that comes
 * too late leaves the item unchecked, so the web library's preview queue asks again. */
export const LINK_PREVIEW_TIMEOUT_MS = 45_000;
/** A preview image smaller than this on either side is a tracking pixel or an icon. */
const PREVIEW_MIN_SIDE = 100;
const PREVIEW_TRIES = 3;
const ICON_TRIES = 4;
/** Icons at least this large look sharp on a card; smaller ones are a last resort. */
const LARGE_ICON = 64;
/** iOS draws an apple-touch-icon without `sizes` at 180 px. */
const TOUCH_ICON_SIZE = 180;
const DESCRIPTION_MAX = 1000;
const SITE_NAME_MAX = 200;
const TITLE_MAX = 500;
/** Outcomes kept for idle(); the event page never needs more. */
const OUTCOMES_KEPT = 50;

type Row = Record<string, unknown>;

/** Asset metadata from link-preview, as fetch-url returns it, stored in bucket derived. */
export interface AssetMeta {
  role: 'preview' | 'icon';
  acquisition: 'server_fetch';
  bucket: 'derived';
  /** `<user id>/<sha256>` */
  storage_path: string;
  sha256: string;
  bytes: number;
  mime: string;
  width: number | null;
  height: number | null;
  source_image_url: string;
  final_url: string;
}

/** The link-preview Edge Function's reply. */
export interface ServerPreview {
  title: string | null;
  description: string | null;
  siteName: string | null;
  themeColor: string | null;
  canonical: string | null;
  preview: AssetMeta | null;
  icon: AssetMeta | null;
}

export interface FetchedImage {
  bytes: Uint8Array;
  mime: string;
  acquisition: string;
  url: string;
}

export interface Resource {
  bytes: Uint8Array;
  /** The Content-Type header. */
  type: string | null;
  /** The URL after redirects. */
  url: string;
}

/** The browser calls of previews; tests pass a fake. */
export interface PreviewBrowser {
  tab(tabId: number): Promise<browser.tabs.Tab | null>;
  /** readPageHead in the tab's top frame. */
  readHead(tabId: number): Promise<PageHead | null>;
  /** The tab is the one its window shows, so captureVisibleTab captures it. */
  isShown(tab: browser.tabs.Tab): Promise<boolean>;
  /** A JPEG of the visible tab; `scale` is device pixels per CSS pixel (null: the window's). */
  capture(windowId: number, scale: number | null): Promise<Uint8Array | null>;
  /** The option "Take a screenshot when I save a page". */
  screenshotsOn(): Promise<boolean>;
  /**
   * A page or manifest, without cookies; null when the answer is final (a 4xx, over the cap,
   * or `fromPage` — a URL the page chose — at an address that is not public). Throws when
   * another try may work (no network, a timeout, a 5xx, 408 or 429).
   */
  fetchResource(
    url: string,
    maxBytes: number,
    options?: { fromPage?: boolean },
  ): Promise<Resource | null>;
  /**
   * An image by the routes the access allows (06); null when no route gave one. `tab` (the page
   * still showing in it) adds the in-page routes; `pageUrl` is the page the image is for.
   */
  fetchImage(
    account: Account,
    url: string,
    options: {
      maxBytes: number;
      tab: browser.tabs.Tab | null;
      pageUrl: string;
      server: boolean;
    },
  ): Promise<FetchedImage | null>;
  /** Host permission for the URL's origin (an activeTab grant is not reported). */
  granted(url: string): Promise<boolean>;
  /** The host permissions the extension holds now, as one string that changes when they do. */
  permissionsKey(): Promise<string>;
  parse(html: string): Document;
  canvas: CanvasBackend;
  /** `itemId`: the server reads what the item has and fetches only the rest (WP-10.39). */
  linkPreview(
    account: Account,
    url: string,
    itemId?: string,
  ): Promise<ServerPreview | { error: string }>;
  /** The bytes of an object link-preview stored, sha256 checked. */
  download(account: Account, asset: AssetMeta): Promise<Uint8Array>;
}

/** What a page save read in the tab, before its commit. */
export interface PageRead {
  url: string;
  tab: browser.tabs.Tab | null;
  meta: PageMeta | null;
  /** The visible tab as JPEG bytes. */
  shot: Uint8Array | null;
}

export interface PageOutcome {
  screenshot: boolean;
  preview: boolean;
  icon: boolean;
  /** The homepage was read for what the page lacks. */
  homepage: boolean;
  /** The web manifest was read for icons or the name. */
  manifest: boolean;
}

export interface LinkOutcome {
  preview: boolean;
  icon: boolean;
}

export interface LinkPreviewDeps {
  log: Logger;
  sync(): void;
  browser?: PreviewBrowser;
  /** Milliseconds since the epoch; tests pass a clock. */
  now?: () => number;
}

/** A backfill item whose page read failed on the network: how often, and when to try next. */
interface BackfillRetry {
  tries: number;
  next: number;
}

/** Origin patterns found not granted while the host permissions were `key`. */
interface BackfillUngranted {
  key: string;
  origins: string[];
}

/** The origin pattern of a URL, or null when it has none. */
const originOf = (url: string): string | null => {
  try {
    return originPattern(url);
  } catch {
    return null;
  }
};

// -- icons ----------------------------------------------------------------------------------

const largest = (icon: PageIcon): number =>
  icon.sizes.length
    ? Math.max(...icon.sizes)
    : icon.rel === 'apple-touch-icon'
      ? TOUCH_ICON_SIZE
      : 0;

const isSvg = (icon: PageIcon): boolean =>
  icon.any ||
  icon.type === 'image/svg+xml' ||
  /^data:image\/svg\+xml[,;]/i.test(icon.url) ||
  /\.svgz?(?:[?#]|$)/i.test(icon.url);

/** The icon's rank: lower is better. */
function tier(icon: PageIcon): number {
  if (icon.rel === 'mask-icon') return 7; // a one-color mask for Safari's pinned tabs
  if (icon.rel === 'apple-touch-icon') return 1;
  const large = largest(icon) >= LARGE_ICON;
  if (icon.rel === 'manifest') {
    const any = icon.purpose?.includes('any') ?? true;
    if (large || isSvg(icon)) return any ? 3 : 4;
    return 6;
  }
  return large || isSvg(icon) ? 2 : 5;
}

/** No icon on the page looks sharp: its web manifest may have better ones. */
export function needsManifest(icons: PageIcon[]): boolean {
  return !icons.some((icon) => tier(icon) <= 2);
}

/**
 * The icon URLs to try, best first: apple-touch-icon, page icons of 64 px or more and SVG, the
 * manifest's icons ("any" before "maskable"), smaller icons, the mask icon, then /favicon.ico.
 * Larger first inside each group; ties keep document order.
 */
export function chooseIcon(
  icons: PageIcon[],
  manifestIcons: PageIcon[],
  pageUrl: string,
): string[] {
  const ranked = [...icons, ...manifestIcons]
    .map((icon, order) => ({ icon, order, tier: tier(icon), size: largest(icon) }))
    .sort((a, b) => a.tier - b.tier || b.size - a.size || a.order - b.order)
    .map((r) => r.icon.url);
  try {
    ranked.push(new URL('/favicon.ico', pageUrl).href);
  } catch {
    // Not a URL: no fallback.
  }
  return [...new Set(ranked)];
}

// -- helpers --------------------------------------------------------------------------------

/** Rejects after `ms`; the late result of the call is dropped. */
function withTimeout<T>(promise: Promise<T>, ms: number, what: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${what}_timeout`)), ms);
  });
  promise.catch(() => undefined);
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

const withoutHash = (url: string): string => url.split('#')[0];

/** Same document: the address without its fragment. */
const samePage = (a: string | undefined | null, b: string): boolean =>
  !!a && withoutHash(a) === withoutHash(b);

function isHomepage(url: string): boolean {
  try {
    return new URL(url).pathname === '/';
  } catch {
    return true;
  }
}

const bareHost = (url: string): string | null => {
  try {
    return new URL(url).hostname.toLowerCase().replace(/^www\./, '');
  } catch {
    return null;
  }
};

/** Collapses whitespace and cuts at `max` characters with an ellipsis. */
export function clipText(value: string | null | undefined, max: number): string | null {
  const v = value?.replace(/\s+/g, ' ').trim();
  if (!v) return null;
  const chars = [...v];
  return chars.length <= max
    ? v
    : `${chars
        .slice(0, max - 1)
        .join('')
        .trimEnd()}…`;
}

const live = (row: Row | null): row is Row => !!row && !row.deleted_at && !row.purged_at;

/** A live asset that is not failed: a failed preview or icon is looked up again (phase-8 R2). */
const usable = (asset: Row | null): asset is Row => live(asset) && asset.state !== 'failed';

/** The roles that are a picture of the item (lacksPicture). */
const PICTURE_ROLES = new Set(['original', 'polished', 'screenshot', 'preview']);

const empty = (value: unknown): boolean => value === null || value === undefined || value === '';

/** HTML bytes as text: the charset of the header or the first <meta charset>, else UTF-8. */
export function decodeHtml(bytes: Uint8Array, type: string | null): string {
  const declared =
    /charset\s*=\s*["']?([\w-]+)/i.exec(type ?? '')?.[1] ??
    /<meta[^>]+charset\s*=\s*["']?([\w-]+)/i.exec(
      new TextDecoder('latin1').decode(bytes.subarray(0, 2048)),
    )?.[1];
  try {
    return new TextDecoder(declared ?? 'utf-8').decode(bytes);
  } catch {
    return new TextDecoder('utf-8').decode(bytes);
  }
}

const isHtml = (type: string | null): boolean =>
  !type || /^(text\/html|application\/xhtml\+xml)\b/i.test(type.trim());

/**
 * The fields a save writes with the item: the head's description, site name and theme color,
 * and the time previews were looked up. With `existing`, only what that row lacks.
 */
export function headFields(meta: PageMeta | null, checkedAt: string, existing?: Row | null): Row {
  const values: Row = {
    source_description: clipText(meta?.description, DESCRIPTION_MAX),
    source_site_name: clipText(meta?.siteName, SITE_NAME_MAX),
    source_theme_color: meta?.themeColor ?? null,
    preview_checked_at: checkedAt,
  };
  if (!existing) return values;
  const out: Row = {};
  for (const [key, value] of Object.entries(values)) {
    if (!empty(value) && empty(existing[key])) out[key] = value;
  }
  return out;
}

/**
 * A link-preview error that will not change on a retry: the address is refused or broken. A 404
 * is the function missing (it never answers 404 for a page), so a later try may work (WP-10.37).
 */
const permanent = (error: string): boolean =>
  /^server_4\d\d\b/.test(error) && !/^server_(401|404|408|429)\b/.test(error);

// -- the service ----------------------------------------------------------------------------

export class LinkPreviews {
  readonly browser: PreviewBrowser;
  private readonly pending = new Set<Promise<void>>();
  private outcomes: (PageOutcome | LinkOutcome)[] = [];
  private backfilling = false;

  constructor(private readonly deps: LinkPreviewDeps) {
    this.browser = deps.browser ?? browserPreviews;
  }

  /**
   * At the user's action, before the save commits: the head of the tab's page, the tab (for the
   * in-page image routes, with or without a screenshot) and, when the option is on, the
   * screenshot. A tab that shows another page by now gives none of them.
   */
  async readPage(
    tabId: number | undefined,
    url: string,
    options: { screenshot?: boolean } = {},
  ): Promise<PageRead> {
    const read: PageRead = { url, tab: null, meta: null, shot: null };
    if (tabId === undefined) return read;
    // The viewport of the page the head came from; it sizes the screenshot.
    let viewport: { width: number; dpr: number } | null = null;
    try {
      const head = await withTimeout(this.browser.readHead(tabId), HEAD_TIMEOUT_MS, 'head');
      if (!head) throw new Error('no_head');
      if (!samePage(head.url, url)) throw new Error('page_changed');
      read.meta = parsePageMeta(
        headDocument(head, (html) => this.browser.parse(html)),
        url,
      );
      viewport = { width: head.viewportWidth, dpr: head.dpr };
    } catch (error) {
      this.deps.log.log('info', 'preview', 'preview_head_unread', errorFields(error));
    }
    let tab: browser.tabs.Tab;
    try {
      const found = await this.browser.tab(tabId);
      if (!found) throw new Error('no_tab');
      if (found.url && !samePage(found.url, url)) throw new Error('page_changed');
      tab = read.tab = found;
    } catch (error) {
      this.deps.log.log('info', 'preview', 'preview_tab_unread', errorFields(error));
      return read;
    }
    if (options.screenshot === false) return read;
    try {
      if (!(await this.browser.screenshotsOn())) return read;
      if (tab.windowId === undefined) throw new Error('no_window');
      if (!(await this.browser.isShown(tab))) {
        this.deps.log.log('info', 'preview', 'preview_screenshot_skipped', { reason: 'hidden' });
        return read;
      }
      const scale =
        viewport && viewport.width > 0
          ? Math.min(viewport.dpr || 1, SCREENSHOT_MAX_WIDTH / viewport.width)
          : null;
      read.shot = await withTimeout(
        this.browser.capture(tab.windowId, scale),
        CAPTURE_TIMEOUT_MS,
        'capture',
      );
    } catch (error) {
      this.deps.log.log('info', 'preview', 'preview_screenshot_failed', errorFields(error));
    }
    return read;
  }

  /** The head fields a save writes with its item (headFields), now as preview_checked_at. */
  fields(read: PageRead, existing?: Row | null): Row {
    return headFields(read.meta, new Date().toISOString(), existing);
  }

  /** After the save's commit: the homepage, the manifest and the images, in the background. */
  start(account: Account, itemId: string, read: PageRead): void {
    this.track(this.fill(account, itemId, read));
  }

  /**
   * A screenshot of the clicked element (a linked video's player, WP-10.60) as role screenshot,
   * in the background, with the cover rules of writeAsset: it beats a preview image as the cover.
   */
  startShot(account: Account, itemId: string, jpeg: Uint8Array): void {
    this.track(
      this.step(itemId, 'screenshot', () => this.attachScreenshot(account, itemId, jpeg)).then(
        (screenshot) => {
          if (screenshot) this.deps.sync();
          return { screenshot, preview: false, icon: false, homepage: false, manifest: false };
        },
      ),
    );
  }

  /** "Save link for later", in the background. */
  startLink(account: Account, itemId: string, url: string, options: { local?: boolean } = {}) {
    this.track(this.saveLink(account, itemId, url, options));
  }

  /** Waits for the running jobs; returns the outcomes finished since the last call. */
  async idle(): Promise<(PageOutcome | LinkOutcome)[]> {
    while (this.pending.size) await Promise.all([...this.pending]);
    const out = this.outcomes;
    this.outcomes = [];
    return out;
  }

  private track(job: Promise<PageOutcome | LinkOutcome>): void {
    const run: Promise<void> = job
      .then((outcome) => {
        this.outcomes.push(outcome);
        if (this.outcomes.length > OUTCOMES_KEPT) this.outcomes.shift();
      })
      .catch((error) => this.deps.log.log('warn', 'preview', 'preview_failed', errorFields(error)))
      .finally(() => this.pending.delete(run));
    this.pending.add(run);
  }

  /**
   * A link's preview: read by the extension when it may read the host (`local`: the link is on
   * the page's origin, which activeTab grants), else by link-preview. A refused address is
   * checked once; no session or no network leaves it for later.
   */
  async saveLink(
    account: Account,
    itemId: string,
    url: string,
    options: { local?: boolean } = {},
  ): Promise<LinkOutcome> {
    const none: LinkOutcome = { preview: false, icon: false };
    try {
      // Nothing a lookup would give is missing: no call (WP-10.39).
      if (await this.hasEverything(account, itemId)) {
        await this.checked(account, itemId);
        return { preview: true, icon: true };
      }
      if (options.local || (await this.browser.granted(url))) {
        const page = await this.fillFromPage(account, itemId, url);
        if (typeof page === 'object') return { preview: page.preview, icon: page.icon };
      }
      const reply = await this.browser.linkPreview(account, url, itemId);
      if ('error' in reply) {
        this.deps.log.log('info', 'preview', 'link_preview_unavailable', {
          item: itemId,
          error: reply.error.split(' ')[0],
          detail: reply.error.split(' ')[1] ?? null,
        });
        if (permanent(reply.error)) await this.checked(account, itemId);
        return none;
      }
      return await this.fromServer(account, itemId, reply);
    } catch (error) {
      this.deps.log.log('warn', 'preview', 'link_preview_failed', {
        item: itemId,
        ...errorFields(error),
      });
      return none;
    }
  }

  /**
   * Old saves without a preview on hosts the extension may read, newest first, at most
   * BACKFILL_PER_RUN. Each is checked once its outcome is final (the page was read, or it never
   * will be), so no device asks again. A network failure leaves it for a later alarm and the web
   * library's queue: an hour later, then two, and after BACKFILL_TRIES failures it is checked
   * too. Items waiting for their next try are passed over, so older ones get their turn, and so
   * are items on hosts this device found it may not read: each host is asked about once until
   * the host permissions change (they stay unchecked: the web library's queue asks link-preview
   * for them). No screenshot: the tab is not open.
   */
  async backfill(account: Account): Promise<number> {
    if (this.backfilling) return 0;
    this.backfilling = true;
    let done = 0;
    const now = this.deps.now?.() ?? Date.now();
    try {
      const saved = await account.store.get<Record<string, BackfillRetry>>(
        BACKFILL_RETRIES_KEY,
        {},
      );
      const retries: Record<string, BackfillRetry> = {};
      const key = await this.browser.permissionsKey().catch(() => null);
      const memo =
        key === null
          ? null
          : await account.store.get<BackfillUngranted | null>(BACKFILL_UNGRANTED_KEY, null);
      const ungranted = new Set(memo && memo.key === key ? memo.origins : []);
      const asked = new Map<string, boolean>();
      let learned = memo?.key !== key;
      /** Host permission for the URL, asked once per origin; an origin without one is known. */
      const mayRead = async (url: string): Promise<boolean> => {
        const origin = originOf(url);
        if (origin === null) return false;
        const known = asked.get(origin);
        if (known !== undefined) return known;
        let ok: boolean;
        try {
          ok = await this.browser.granted(url);
        } catch {
          return false;
        }
        asked.set(origin, ok);
        if (!ok && key !== null) {
          ungranted.add(origin);
          learned = true;
        }
        return ok;
      };
      /** Marks the item checked; false when that write failed. */
      const check = (id: string) =>
        this.checked(account, id).then(
          () => true,
          (error: unknown) => {
            this.deps.log.log('warn', 'preview', 'preview_backfill_failed', errorFields(error));
            return false;
          },
        );
      const candidates = await account.store.latest(
        'items',
        BACKFILL_SCAN,
        (r) =>
          BACKFILL_TYPES.has(String(r.type)) &&
          live(r) &&
          empty(r.preview_checked_at) &&
          typeof r.source_url === 'string' &&
          /^https?:\/\//i.test(r.source_url) &&
          !ungranted.has(originOf(r.source_url) ?? ''),
      );
      // Entries of items that are no longer candidates (checked, deleted) go.
      for (const item of candidates) {
        const id = item.id as string;
        if (saved[id]) retries[id] = saved[id];
      }
      for (const item of candidates) {
        if (done >= BACKFILL_PER_RUN) break;
        const id = item.id as string;
        if ((retries[id]?.next ?? 0) > now) continue;
        const url = String(item.source_url);
        // An item with everything a read would give is checked without one (WP-10.39).
        if (await this.hasEverything(account, id).catch(() => false)) {
          await check(id);
          continue;
        }
        if (!(await mayRead(url))) continue;
        done++;
        let outcome: PageOutcome | 'unreadable' | 'retry';
        try {
          // A page that was read wrote preview_checked_at with its fields.
          outcome = await this.fillFromPage(account, id, url);
        } catch (error) {
          this.deps.log.log('warn', 'preview', 'preview_backfill_failed', errorFields(error));
          outcome = 'retry';
        }
        if (outcome !== 'retry') {
          delete retries[id];
          if (outcome === 'unreadable') await check(id);
          continue;
        }
        const tries = (retries[id]?.tries ?? 0) + 1;
        if (tries >= BACKFILL_TRIES) {
          this.deps.log.log('info', 'preview', 'preview_backfill_given_up', { item: id, tries });
          // Kept when the write fails: the next try is the last one again.
          if (await check(id)) delete retries[id];
          else retries[id] = { tries: tries - 1, next: now + BACKFILL_RETRY_MS };
        } else {
          retries[id] = { tries, next: now + BACKFILL_RETRY_MS * 2 ** (tries - 1) };
        }
      }
      await account.store.put(BACKFILL_RETRIES_KEY, retries);
      if (key !== null && learned) {
        const next: BackfillUngranted = { key, origins: [...ungranted] };
        await account.store.put(BACKFILL_UNGRANTED_KEY, next);
      }
      if (done) this.deps.log.log('info', 'preview', 'preview_backfill', { items: done });
    } finally {
      this.backfilling = false;
    }
    return done;
  }

  // -- page jobs ----------------------------------------------------------------------------

  /**
   * Reads a page by its address (no tab), then fills like a page save. 'unreadable': it never
   * will be (a 4xx, not HTML, too large); 'retry': the network failed this time.
   */
  private async fillFromPage(
    account: Account,
    itemId: string,
    url: string,
  ): Promise<PageOutcome | 'unreadable' | 'retry'> {
    let page: Resource | null;
    try {
      page = await this.browser.fetchResource(url, HTML_MAX_BYTES);
    } catch (error) {
      this.deps.log.log('info', 'preview', 'preview_page_unread', {
        item: itemId,
        retry: true,
        ...errorFields(error),
      });
      return 'retry';
    }
    if (!page || !isHtml(page.type)) {
      this.deps.log.log('info', 'preview', 'preview_page_unread', { item: itemId, retry: false });
      return 'unreadable';
    }
    const meta = parsePageMeta(this.browser.parse(decodeHtml(page.bytes, page.type)), page.url);
    return this.fill(account, itemId, { url: page.url, tab: null, meta, shot: null });
  }

  /** The job after a save: fields the item lacks, the screenshot, the preview, the icon. */
  private async fill(account: Account, itemId: string, read: PageRead): Promise<PageOutcome> {
    const outcome: PageOutcome = {
      screenshot: false,
      preview: false,
      icon: false,
      homepage: false,
      manifest: false,
    };
    let wrote = await this.fillFields(account, itemId, read.meta, read.meta?.title ?? null);
    if (read.shot) {
      outcome.screenshot = await this.step(itemId, 'screenshot', () =>
        this.attachScreenshot(account, itemId, read.shot!),
      );
    }
    const around = await this.lookAround(read.url, read.meta, outcome);
    if (around.fields) {
      wrote = (await this.fillFields(account, itemId, around.fields, null)) || wrote;
    }
    const images = (read.meta?.images ?? []).map((i) => i.url).slice(0, PREVIEW_TRIES);
    if (images.length && !(await this.has(account, itemId, 'preview'))) {
      outcome.preview = await this.step(itemId, 'preview', () =>
        this.attachFirst(account, itemId, 'preview', images, read),
      );
    }
    if (!(await this.has(account, itemId, 'icon'))) {
      const icons = chooseIcon(around.icons, around.manifestIcons, read.url).slice(0, ICON_TRIES);
      outcome.icon = await this.step(itemId, 'icon', () =>
        this.attachFirst(account, itemId, 'icon', icons, read),
      );
    }
    this.deps.log.log('info', 'preview', 'preview_saved', { item: itemId, ...outcome });
    if (wrote || outcome.screenshot || outcome.preview || outcome.icon) this.deps.sync();
    return outcome;
  }

  /** Runs one image step; a failure is logged and gives false. */
  private async step(itemId: string, what: string, run: () => Promise<boolean>): Promise<boolean> {
    try {
      return await run();
    } catch (error) {
      this.deps.log.log('info', 'preview', `preview_${what}_not_saved`, {
        item: itemId,
        ...errorFields(error),
      });
      return false;
    }
  }

  /**
   * The homepage when the page is not the homepage and lacks a site name, description or icon,
   * then the web manifest when no icon is sharp or there is still no name. Their values fill only
   * what the page lacks; the homepage's preview image is never used for the page.
   */
  private async lookAround(
    url: string,
    meta: PageMeta | null,
    outcome: PageOutcome,
  ): Promise<{ fields: PageMeta | null; icons: PageIcon[]; manifestIcons: PageIcon[] }> {
    let home: PageMeta | null = null;
    const lacks = !meta?.siteName || !meta.description || !meta.icons.length;
    if (lacks && !isHomepage(url)) {
      home = await this.readHomepage(url);
      outcome.homepage = home !== null;
    }
    const icons = meta?.icons.length ? meta.icons : (home?.icons ?? []);
    const manifestUrl = meta?.icons.length
      ? (meta.manifest ?? home?.manifest)
      : (home?.manifest ?? meta?.manifest);
    const siteName = meta?.siteName ?? home?.siteName ?? null;
    let manifest: Manifest | null = null;
    if (manifestUrl && (needsManifest(icons) || !siteName)) {
      manifest = await this.readManifest(manifestUrl);
      outcome.manifest = manifest !== null;
    }
    const fields =
      home || manifest
        ? ({
            url,
            title: null,
            description: meta?.description ?? home?.description ?? null,
            siteName: siteName ?? manifest?.name ?? manifest?.shortName ?? null,
            themeColor: meta?.themeColor ?? home?.themeColor ?? manifest?.themeColor ?? null,
            canonical: null,
            images: [],
            videos: [],
            icons: [],
            manifest: null,
          } satisfies PageMeta)
        : null;
    return { fields, icons, manifestIcons: manifest?.icons ?? [] };
  }

  private async readHomepage(url: string): Promise<PageMeta | null> {
    const home = new URL('/', url).href;
    const page = await this.browser.fetchResource(home, HTML_MAX_BYTES).catch(() => null);
    // A redirect to another site (a sign-in page, a parked domain) is not this site's homepage.
    if (!page || !isHtml(page.type) || bareHost(page.url) !== bareHost(url)) return null;
    try {
      return parsePageMeta(this.browser.parse(decodeHtml(page.bytes, page.type)), page.url);
    } catch {
      return null;
    }
  }

  private async readManifest(url: string): Promise<Manifest | null> {
    const file = await this.browser
      .fetchResource(url, MANIFEST_MAX_BYTES, { fromPage: true })
      .catch(() => null);
    if (!file) return null;
    try {
      const json = JSON.parse(
        new TextDecoder().decode(file.bytes).replace(/^\uFEFF/, ''),
      ) as unknown;
      const manifest = parseManifest(json, file.url);
      return manifest.icons.length || manifest.name || manifest.shortName ? manifest : null;
    } catch {
      return null;
    }
  }

  /** Writes the fields the item still lacks (and the title when it has none). True if any. */
  private async fillFields(
    account: Account,
    itemId: string,
    meta: PageMeta | null,
    title: string | null,
  ): Promise<boolean> {
    return account.store.transaction(async () => {
      const item = await account.store.row('items', itemId);
      if (!live(item)) return false;
      const fields = headFields(meta, new Date().toISOString(), item);
      const clipped = clipText(title, TITLE_MAX);
      if (clipped && empty(item.title)) fields.title = clipped;
      if (!Object.keys(fields).length) return false;
      await account.write('items', itemId, fields);
      return true;
    });
  }

  /**
   * The item has what a lookup gives: a picture (its cover, a preview or a screenshot), the
   * site's icon and a description (the web queue's hasEverything).
   */
  private async hasEverything(account: Account, itemId: string): Promise<boolean> {
    const item = await account.store.row('items', itemId);
    if (!live(item) || empty(item.source_description)) return false;
    const assets = (await account.store.rowsOfItem('assets', itemId)).filter(
      (a) => a.deleted_at == null && a.state !== 'failed',
    );
    return (
      assets.some((a) => a.role === 'icon') &&
      (!empty(item.cover_asset_id) ||
        assets.some((a) => a.role === 'preview' || a.role === 'screenshot'))
    );
  }

  /** preview_checked_at, so no device looks this item up again. */
  private async checked(account: Account, itemId: string): Promise<void> {
    await account.store.transaction(async () => {
      const item = await account.store.row('items', itemId);
      if (!live(item) || !empty(item.preview_checked_at)) return;
      await account.write('items', itemId, { preview_checked_at: new Date().toISOString() });
    });
  }

  /**
   * No picture of any kind: no listing photo, screenshot or preview image (an icon is not one).
   * A listing saved before listing saves took screenshots (WP-10.58).
   */
  async lacksPicture(account: Account, itemId: string): Promise<boolean> {
    return !(await account.store.rowsOfItem('assets', itemId)).some(
      (a) => usable(a) && PICTURE_ROLES.has(String(a.role)),
    );
  }

  private async has(account: Account, itemId: string, role: AssetRole): Promise<boolean> {
    return (await account.store.rowsOfItem('assets', itemId)).some(
      (a) => a.role === role && usable(a),
    );
  }

  /** The screenshot, at most SCREENSHOT_MAX_WIDTH wide, as the cover. */
  private async attachScreenshot(account: Account, itemId: string, shot: Uint8Array) {
    const bytes = await this.fitWidth(shot);
    const prepared = await prepareImage(bytes, 'image/jpeg', this.browser.canvas);
    if (prepared.width === null) throw new Error('not_decodable');
    return (
      (await this.writeAsset(
        account,
        itemId,
        'screenshot',
        'screenshot',
        prepared,
        prepared,
        null,
      )) === true
    );
  }

  /** A JPEG no wider than SCREENSHOT_MAX_WIDTH (a window at a high zoom or a wide display). */
  private async fitWidth(jpeg: Uint8Array): Promise<Uint8Array> {
    const { canvas } = this.browser;
    const image = await canvas.decode(
      new Blob([jpeg as Uint8Array<ArrayBuffer>], { type: 'image/jpeg' }),
    );
    try {
      if (image.width <= SCREENSHOT_MAX_WIDTH) return jpeg;
      const width = SCREENSHOT_MAX_WIDTH;
      const height = Math.max(1, Math.round((image.height * width) / image.width));
      const surface = canvas.surface(width, height);
      const ctx = surface.context();
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(image.source, 0, 0, width, height);
      const blob = await surface.encode('image/jpeg', SCREENSHOT_QUALITY);
      return new Uint8Array(await blob.arrayBuffer());
    } finally {
      image.close();
    }
  }

  /**
   * The first URL that gives a usable image, stored with `role`. A candidate that fails at any
   * step (fetch or preparation) gives way to the next one.
   */
  private async attachFirst(
    account: Account,
    itemId: string,
    role: 'preview' | 'icon',
    urls: string[],
    read: Pick<PageRead, 'tab' | 'url'>,
  ): Promise<boolean> {
    const preview = role === 'preview';
    for (const url of urls) {
      let image: FetchedImage | null;
      let prepared: Awaited<ReturnType<typeof prepareImage>>;
      try {
        image = await this.browser.fetchImage(account, url, {
          maxBytes: preview ? PREVIEW_MAX_BYTES : ICON_MAX_BYTES,
          tab: read.tab,
          pageUrl: read.url,
          // fetch-url keeps a copy in originals: worth it for the card image, not for an icon.
          server: preview,
        });
        if (!image || image.bytes.length > (preview ? PREVIEW_MAX_BYTES : ICON_MAX_BYTES)) {
          continue;
        }
        prepared = await prepareImage(image.bytes, image.mime, this.browser.canvas);
      } catch (error) {
        this.deps.log.log('info', 'preview', `preview_${role}_fetch_failed`, errorFields(error));
        continue;
      }
      const decoded = prepared.width !== null && prepared.height !== null;
      if (
        preview &&
        (!decoded || prepared.width! < PREVIEW_MIN_SIDE || prepared.height! < PREVIEW_MIN_SIDE)
      ) {
        continue;
      }
      // An icon the canvas cannot draw (some .ico and SVG files) still shows in an <img>.
      if (
        !preview &&
        !decoded &&
        !/^image\/(svg\+xml|x-icon|vnd\.microsoft\.icon)$/.test(image.mime)
      ) {
        continue;
      }
      if (
        (await this.writeAsset(
          account,
          itemId,
          role,
          image.acquisition,
          prepared,
          prepared,
          image.url,
        )) === true
      ) {
        return true;
      }
      return false;
    }
    return false;
  }

  /**
   * link-preview's reply: the fields, then its preview and icon as asset rows. The objects are in
   * Storage already, so they are not copied here or uploaded again: their upload only verifies
   * them. Only a preview that becomes the cover is read back, for its thumbnail (the card image)
   * and dominant color.
   */
  private async fromServer(
    account: Account,
    itemId: string,
    reply: ServerPreview,
  ): Promise<LinkOutcome> {
    const meta: PageMeta = {
      url: reply.canonical ?? '',
      title: reply.title,
      description: reply.description,
      siteName: reply.siteName,
      themeColor: /^#[0-9a-f]{6}$/.test(reply.themeColor ?? '') ? reply.themeColor : null,
      canonical: reply.canonical,
      images: [],
      videos: [],
      icons: [],
      manifest: null,
    };
    // headFields carries preview_checked_at when the item has none yet.
    const wrote = await this.fillFields(account, itemId, meta, reply.title);
    const outcome: LinkOutcome = { preview: false, icon: false };
    for (const asset of [reply.preview, reply.icon]) {
      if (!asset || (asset.role !== 'preview' && asset.role !== 'icon')) continue;
      if (!ownObject(account, asset)) {
        this.deps.log.log('warn', 'preview', 'link_preview_asset_refused', { item: itemId });
        continue;
      }
      if (await this.has(account, itemId, asset.role)) continue;
      outcome[asset.role] = await this.step(itemId, asset.role, async () => {
        let file: StoredFile = {
          mime: asset.mime,
          sha256: asset.sha256,
          width: asset.width,
          height: asset.height,
          size: asset.bytes,
        };
        let image: PreparedImage | null = null;
        const readBack = async () => {
          image = await prepareImage(
            await this.browser.download(account, asset),
            asset.mime,
            this.browser.canvas,
          );
          if (image.sha256 !== asset.sha256) throw new Error('sha256_mismatch');
          file = {
            ...file,
            width: image.width ?? asset.width,
            height: image.height ?? asset.height,
            size: image.bytes.length,
          };
        };
        // writeAsset decides in its transaction whether the preview becomes the cover; only then
        // is it read back, and written again with its thumbnail and color (phase-8 V5).
        const write = () =>
          this.writeAsset(
            account,
            itemId,
            asset.role,
            'server_fetch',
            file,
            image,
            asset.source_image_url,
          );
        let wrote = await write();
        if (wrote === 'needs_image') {
          // Never a cover without its card image (phase-7).
          await readBack();
          wrote = await write();
        }
        return wrote === true;
      });
    }
    this.deps.log.log('info', 'preview', 'link_preview_saved', { item: itemId, ...outcome });
    if (wrote || outcome.preview || outcome.icon) this.deps.sync();
    return outcome;
  }

  /**
   * The asset row, its bytes and upload, in one transaction. The screenshot becomes the cover
   * when the item has none or only a preview image; a preview image only when it has none. The
   * cover gets a thumbnail from `image` (the card image); the others do not. False when the item
   * is gone; `needs_image`, writing nothing, when it would be the cover and `image` is null (the
   * caller reads the picture back and writes again).
   */
  private writeAsset(
    account: Account,
    itemId: string,
    role: 'screenshot' | 'preview' | 'icon',
    acquisition: string,
    file: PreparedFile | StoredFile,
    image: Pick<PreparedImage, 'thumbnail' | 'dominantColor'> | null,
    sourceImageUrl: string | null,
  ): Promise<boolean | 'needs_image'> {
    return account.store.transaction(async () => {
      const item = await account.store.row('items', itemId);
      if (!live(item)) return false;
      let cover = false;
      if (role !== 'icon') {
        const current =
          typeof item.cover_asset_id === 'string'
            ? await account.store.row('assets', item.cover_asset_id)
            : null;
        cover = !usable(current) || (role === 'screenshot' && current.role === 'preview');
      }
      if (cover && !image) return 'needs_image';
      const assetId = uuid7();
      await putAsset(
        account,
        assetId,
        file,
        assetRow(account, itemId, role, acquisition, file, sourceImageUrl),
      );
      if (cover) await writeCover(account, itemId, assetId, image);
      return true;
    });
  }
}

/** An object link-preview stored where this account's asset row will say it is (02 assets). */
const ownObject = (account: Account, asset: AssetMeta): boolean =>
  asset.bucket === 'derived' &&
  /^[0-9a-f]{64}$/.test(asset.sha256) &&
  asset.storage_path === `${account.userId}/${asset.sha256}` &&
  typeof asset.mime === 'string' &&
  asset.mime.startsWith('image/') &&
  Number.isInteger(asset.bytes) &&
  asset.bytes > 0;

// -- the browser ----------------------------------------------------------------------------

/**
 * One request without cookies (a CORS-enabled CDN, or a host the extension may read). A request
 * that starts at an address that is not local is not read when a redirect brought it to a local
 * one (routes.ts leftPublic).
 */
async function plainFetch(url: string, maxBytes: number, credentials: RequestCredentials) {
  const res = await fetch(url, {
    credentials,
    signal: AbortSignal.timeout(RESOURCE_TIMEOUT_MS),
  });
  const left = leftPublic(url, res);
  if (left) {
    await res.body?.cancel();
    return { ok: false as const, error: `redirect_not_public ${left}` };
  }
  if (!res.ok) {
    await res.body?.cancel();
    return { ok: false as const, error: `http_${res.status}` };
  }
  const bytes = await readCapped(res, maxBytes);
  if (!bytes) return { ok: false as const, error: 'too_large' };
  return { ok: true as const, bytes, type: res.headers.get('content-type'), url: res.url || url };
}

/** The routes for an image without a tab: data:, the event page, then fetch-url. */
function tablessExecutors(account: Account, maxBytes: number): Executors {
  const none = (): Promise<Fetched> => Promise.resolve({ ok: false, error: 'no_tab' });
  return {
    dataUrl: async (url) => {
      const res = await fetch(url);
      return {
        ok: true,
        bytes: new Uint8Array(await res.arrayBuffer()),
        contentType: res.headers.get('content-type'),
      };
    },
    pageFetch: none,
    pageCanvas: none,
    backgroundFetch: async (url, credentials) => {
      try {
        const r = await plainFetch(url, maxBytes, credentials);
        return r.ok ? { ok: true, bytes: r.bytes, contentType: r.type } : r;
      } catch (error) {
        return { ok: false, error: `network ${String(error)}` };
      }
    },
    serverFetch: (url) => serverFetch(account, url, maxBytes),
  };
}

const granted = (url: string): Promise<boolean> =>
  browser.permissions.contains({ origins: [originPattern(url)] }).catch(() => false);

/** The extension's host permissions, sorted, as one string. */
const permissionsKey = async (): Promise<string> => {
  const all = await browser.permissions.getAll();
  return JSON.stringify([...(all.origins ?? [])].sort());
};

/** The event page's PreviewBrowser. */
export const browserPreviews: PreviewBrowser = {
  tab: (tabId) => browser.tabs.get(tabId).catch(() => null),
  async readHead(tabId) {
    const [injection] = await browser.scripting.executeScript({
      target: { tabId },
      func: readPageHead,
    });
    const head = injection?.result as PageHead | undefined;
    return head && typeof head === 'object' && typeof head.html === 'string' ? head : null;
  },
  async isShown(tab) {
    if (tab.id === undefined || tab.windowId === undefined) return false;
    const [fresh, win] = await Promise.all([
      browser.tabs.get(tab.id),
      browser.windows.get(tab.windowId),
    ]);
    return fresh.active && !fresh.discarded && win.state !== 'minimized';
  },
  async capture(windowId, scale) {
    const url = await browser.tabs.captureVisibleTab(windowId, {
      format: 'jpeg',
      quality: Math.round(SCREENSHOT_QUALITY * 100),
      ...(scale ? { scale } : {}),
    });
    return new Uint8Array(await (await fetch(url)).arrayBuffer());
  },
  async screenshotsOn() {
    return readScreenshotOption();
  },
  async fetchResource(url, maxBytes, options) {
    // A URL the page chose (its manifest) is read only at a public address, as its images are.
    if (options?.fromPage && !looksPublic(url)) return null;
    // A network failure or timeout throws (another try may work).
    const r = await plainFetch(url, maxBytes, 'omit');
    if (r.ok) return { bytes: r.bytes, type: r.type, url: r.url };
    if (/^http_(5\d\d|408|429)$/.test(r.error)) throw new Error(r.error);
    return null;
  },
  async fetchImage(account, url, { maxBytes, tab, pageUrl, server }) {
    const allowed = await granted(url);
    let run: Executors;
    if (tab?.id !== undefined) {
      const tabId = tab.id;
      const inPage = executors(
        {
          itemId: uuid7(),
          tabId,
          windowId: tab.windowId ?? browser.windows.WINDOW_ID_CURRENT,
          frameId: 0,
          pageUrl,
          documentUrl: pageUrl,
          pageTitle: tab.title ?? null,
          srcUrl: url,
          requireDocument: pageUrl,
        },
        (u) => serverFetch(account, u, maxBytes),
        { maxBytes, stayPublic: true },
      );
      // The job runs after the save: the user may have moved on in the tab. The address is
      // checked right before each injection (no address: activeTab ended with a navigation),
      // and the injected script checks it again in the page.
      const stillShown = async () =>
        samePage((await browser.tabs.get(tabId).catch(() => null))?.url, pageUrl);
      const guard =
        (route: (u: string) => Promise<Fetched>) =>
        async (u: string): Promise<Fetched> =>
          (await stillShown()) ? route(u) : { ok: false, error: 'page_changed' };
      run = { ...inPage, pageFetch: guard(inPage.pageFetch), pageCanvas: guard(inPage.pageCanvas) };
    } else {
      run = tablessExecutors(account, maxBytes);
    }
    if (!server) run.serverFetch = () => Promise.resolve({ ok: false, error: 'not_used' });
    // The page chose the URL: no cookies, no private address (plan.ts PlanContext.fromPage).
    const result = await acquire(
      [url],
      { documentUrl: pageUrl, granted: allowed, fromPage: true },
      run,
    );
    if (!result.ok) return null;
    return { bytes: result.bytes, mime: result.mime, acquisition: result.acquisition, url };
  },
  granted,
  permissionsKey,
  parse: (html) => new DOMParser().parseFromString(html, 'text/html'),
  canvas: eventPageCanvas,
  async linkPreview(account, url, itemId) {
    if (!account.env.online()) return { error: 'offline' };
    if (account.userId === UNASSIGNED || (await account.sessionState()) !== 'valid') {
      return { error: 'no_session' };
    }
    if (!looksPublic(url)) return { error: 'server_403 private_address' };
    const call = async (refresh: boolean) => {
      const token = await account.tokens.accessToken(account.userId, refresh ? { refresh } : {});
      if (!token) return null;
      return fetch(`${account.env.supabaseUrl}/functions/v1/link-preview`, {
        method: 'POST',
        headers: {
          apikey: account.env.anonKey,
          authorization: `Bearer ${token}`,
          'content-type': 'application/json',
        },
        body: JSON.stringify(itemId ? { url, item_id: itemId } : { url }),
        signal: AbortSignal.timeout(LINK_PREVIEW_TIMEOUT_MS),
      });
    };
    try {
      let res = await call(false);
      if (res?.status === 401) res = await call(true);
      if (!res) return { error: 'no_session' };
      const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
      if (!res.ok) return { error: `server_${res.status} ${String(body.error ?? '')}`.trim() };
      return body as unknown as ServerPreview;
    } catch (error) {
      return { error: `server ${String(error)}` };
    }
  },
  async download(account, asset) {
    const blob = await account.blobs.download({
      bucket: asset.bucket,
      storage_path: asset.storage_path,
      sha256: asset.sha256,
    });
    return new Uint8Array(await blob.arrayBuffer());
  },
};
