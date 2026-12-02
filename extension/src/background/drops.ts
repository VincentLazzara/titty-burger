// Drops (WP-10.61): what the sidebar and the in-page drop shelf send after the user dropped
// something, saved by the existing save paths. Firefox gives a toolbar button no drop events, so
// these two are the drop targets. Each entry (drop/classify.ts) is one save:
//   file        → image, stored video or file item (acquire/file_capture.ts);
//   image       → the image routes 1-3 (acquire/capture.ts saveDropped), the page as referrer;
//   video_link  → the linked-video save (content/reading/save.ts saveVideoLink) and its preview;
//   link        → "Save link for later" (menu_saves.ts linkItem);
//   page        → the popup's bookmark (popup/bookmark.ts), no screenshot (the page is not shown);
//   text        → "Save selection" (menu_saves.ts textItem).
// A drop is not a user action for permissions.request (Firefox counts only key, mouse, pointer and
// touch events: UserActivation::IsUserInteractionEvent), so no save here asks for access. An image
// on a host without access goes by the background fetch without cookies and fetch-url; when no
// route got it, the item keeps its page and the Retry notice, and the sidebar offers "Allow and
// retry" in a click.
//
// The shelf: its content script (the page's top frame) gives the event page a token and reports
// the user's trusted dragstarts; the drop comes from the shelf's own frame (shelf/shelf.html), which
// must carry that token. Both are refused while the option is off or Firefox gives no access to the
// page. A sidebar drop from page content is credited to the tab of the reported dragstart only when
// that tab is the active tab of the sidebar's window and the drag is still under way (no dragend
// reported, or one less than DRAG_END_GRACE_MS ago); else it has no page. One drop saves up to
// MAX_DROP_ENTRIES things; the rest are reported.
import type { HudState, ImageCapture } from '../acquire/capture';
import {
  FileTooLarge,
  saveDroppedFile,
  type FileDeps,
  type FileKind,
} from '../acquire/file_capture';
import { needsHostPermission, originPattern, urlKind, type Inspection } from '../acquire/plan';
import type { ClickContext } from '../acquire/routes';
import type { SavedInfo } from '../content/hud/types';
import { saveVideoLink } from '../content/reading/save';
import { webUrl, type DropEntry, type DropKind } from '../drop/classify';
import { readShelfOption } from '../drop/shelf_option';
import { bookmarkPage } from '../popup/bookmark';
import type { Account } from '../sync/engine';
import { uuid7 } from '../sync/hlc';
import type { Install } from '../sync/install';
import type { LinkPreviews } from './link_preview';
import { errorFields, type Logger } from './log';
import type { MenuSaves } from './menu_saves';

export const MAX_DROP_ENTRIES = 50;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * Most tabs a drop is credited to after its dragstart: a drag from a page to the sidebar takes
 * seconds. Older, the drop has no page (no source and no in-page route).
 */
export const DRAG_CREDIT_MS = 30_000;
/**
 * The source tab reports its dragend when the drop is over; the sidebar's drop message can come
 * just after it. A drag that ended longer ago than this is not the drop's.
 */
export const DRAG_END_GRACE_MS = 2_000;
const TOKENS_KEY = 'saver.shelf.tokens';
const TOKENS_PER_TAB = 4;

/**
 * From the sidebar. `fromPage`: the drag came from page content (text/_moz_htmlcontext); the
 * event page credits the tab whose shelf script reported the drag's trusted dragstart, when that
 * tab is the active one of `windowId` (the sidebar's window) and the drag is still under way.
 */
export interface DropSaveRequest {
  cmd: 'dropSave';
  entries: DropEntry[];
  files: File[];
  fromPage: boolean;
  windowId: number | null;
}

/** The image a trusted dragstart started on, kept by the content script under `itemId`. */
export interface DraggedImage {
  itemId: string;
  url: string;
  inspection: Inspection | null;
}

/** The shelf's messages: its content script (top frame) and its frame (shelf/shelf.html). */
export type ShelfRequest =
  /** Content script: the token its frame will carry. */
  | { cmd: 'shelfHello'; token: string }
  /** Content script: the user's trusted dragstart in this tab. */
  | { cmd: 'shelfDragStart'; image: DraggedImage | null }
  /** Content script: the dragend of that drag (the drop, or the drag given up, is over). */
  | { cmd: 'shelfDragEnd' }
  /** Frame: the drop it received. */
  | { cmd: 'shelfDrop'; token: string; entries: DropEntry[]; files: File[] }
  /** Frame: its drag state, for the content script. */
  | { cmd: 'shelfRelay'; token: string; phase: 'over' | 'leave' | 'saving' | 'done' };

const SHELF_COMMANDS = new Set([
  'shelfHello',
  'shelfDragStart',
  'shelfDragEnd',
  'shelfDrop',
  'shelfRelay',
]);
const RELAY_PHASES = new Set(['over', 'leave', 'saving', 'done']);

/** A drop another extension page sends the shelf frame (shelf/shelf.ts); not for the event page. */
export function isFrameDrop(message: unknown): boolean {
  return (message as { cmd?: unknown } | null)?.cmd === 'shelfFrameDrop';
}

export function isShelfRequest(message: unknown): message is ShelfRequest {
  const cmd = (message as { cmd?: unknown } | null)?.cmd;
  return typeof cmd === 'string' && SHELF_COMMANDS.has(cmd);
}

/** The browser calls of the shelf checks (a stub in tests). */
export interface DropApi {
  getTab(tabId: number): Promise<browser.tabs.Tab | null>;
  sendToTab(tabId: number, message: unknown): Promise<void>;
  /** Host permission for the URL's origin (permissions.contains). */
  hasAccess(url: string): Promise<boolean>;
  /** The option "Show a drop target when I drag on a page". */
  shelfOn(): Promise<boolean>;
  frameUrl(): string;
  extensionId(): string;
  loadTokens(): Promise<Record<string, string[]>>;
  saveTokens(tokens: Record<string, string[]>): Promise<void>;
}

export const browserDrops: DropApi = {
  getTab: (tabId) => browser.tabs.get(tabId).catch(() => null),
  async sendToTab(tabId, message) {
    await browser.tabs.sendMessage(tabId, message, { frameId: 0 }).catch(() => undefined);
  },
  async hasAccess(url) {
    try {
      return await browser.permissions.contains({ origins: [originPattern(url)] });
    } catch {
      return false;
    }
  },
  shelfOn: readShelfOption,
  frameUrl: () => browser.runtime.getURL('shelf/shelf.html'),
  extensionId: () => browser.runtime.id,
  async loadTokens() {
    const stored = (await browser.storage.session.get(TOKENS_KEY))[TOKENS_KEY];
    return stored && typeof stored === 'object' ? (stored as Record<string, string[]>) : {};
  },
  async saveTokens(tokens) {
    await browser.storage.session.set({ [TOKENS_KEY]: tokens });
  },
};

export type DropFailure =
  | 'too_large'
  | 'video_too_large'
  | 'unreadable'
  | 'not_web_page'
  | 'empty'
  | 'failed'
  /** More entries than one drop saves: `label` is how many were not saved. */
  | 'too_many';

export interface DropResult {
  kind: DropKind;
  /** The saved file's kind, for a file. */
  fileKind?: FileKind;
  /** A file's name or the address, for the list. */
  label: string;
  ok: boolean;
  itemId?: string;
  /** An image item whose file no route got: it is saved with its page and Retry. */
  imagePending?: boolean;
  /** The host the extension has no access to (an image whose file was not saved). */
  needsAccess?: string | null;
  /** The origins to ask for before Retry. */
  origins?: string[];
  /** A bookmark of this address was saved before. */
  already?: boolean;
  reason?: DropFailure;
}

export interface DropDeps {
  install(): Promise<Install>;
  log: Logger;
  sync(): void;
  images: ImageCapture;
  menus: MenuSaves;
  previews?: LinkPreviews;
  show(tabId: number, state: HudState): Promise<boolean>;
  describe(account: Account, itemId: string): Promise<SavedInfo>;
  /** The canvas and video probe of file saves (tests pass node ones). */
  files?: FileDeps;
  api?: DropApi;
  now?(): number;
}

/** The page a drag came from: the source of a dropped image, link or text. */
export interface DropPage {
  tabId: number;
  windowId: number;
  url: string;
  title: string | null;
}

type Reply<T = unknown> = { ok: true; value: T } | { ok: false; error: string };

const str = (value: unknown): string | null => (typeof value === 'string' ? value : null);

/** Checks one entry from a page or the sidebar; null when it is not a valid entry. */
export function validEntry(value: unknown, files: number): DropEntry | null {
  const e = value as Record<string, unknown> | null;
  if (!e || typeof e !== 'object') return null;
  switch (e.kind) {
    case 'file': {
      const index = Number(e.index);
      return Number.isInteger(index) && index >= 0 && index < files
        ? { kind: 'file', index, name: str(e.name) ?? '' }
        : null;
    }
    case 'image': {
      const url = str(e.url);
      if (!url || (urlKind(url) !== 'http' && urlKind(url) !== 'data')) return null;
      const i = e.inspection as Record<string, unknown> | null | undefined;
      const inspection =
        i && typeof i === 'object'
          ? {
              srcsets: Array.isArray(i.srcsets)
                ? i.srcsets.filter((s): s is string => typeof s === 'string')
                : [],
              baseUrl: str(i.baseUrl) ?? '',
              currentSrc: str(i.currentSrc),
              src: str(i.src),
            }
          : null;
      return { kind: 'image', url, inspection };
    }
    case 'video_link':
    case 'link':
    case 'page': {
      const url = webUrl(str(e.url));
      return url ? { kind: e.kind, url, title: str(e.title)?.slice(0, 500) ?? null } : null;
    }
    case 'text': {
      const text = str(e.text);
      return text && text.trim() ? { kind: 'text', text: text.slice(0, 200_000) } : null;
    }
    default:
      return null;
  }
}

/** The dragged image a content script reported; null when it is not valid. */
function validImage(value: unknown): DraggedImage | null {
  const v = value as Record<string, unknown> | null;
  if (!v || typeof v !== 'object' || typeof v.itemId !== 'string' || !UUID.test(v.itemId)) {
    return null;
  }
  const entry = validEntry({ kind: 'image', url: v.url, inspection: v.inspection }, 0);
  return entry?.kind === 'image'
    ? { itemId: v.itemId, url: entry.url, inspection: entry.inspection }
    : null;
}

function pageOfTab(tab: browser.tabs.Tab | null): DropPage | null {
  const url = webUrl(tab?.url);
  if (tab?.id === undefined || !url) return null;
  return {
    tabId: tab.id,
    windowId: tab.windowId ?? browser.windows.WINDOW_ID_CURRENT,
    url,
    title: tab.title ?? null,
  };
}

function label(entry: DropEntry): string {
  switch (entry.kind) {
    case 'file':
      return entry.name;
    case 'text':
      return entry.text.replace(/\s+/g, ' ').trim().slice(0, 80);
    default:
      return entry.url.startsWith('data:') ? entry.url.slice(0, 30) : entry.url;
  }
}

export class DropSaves {
  private readonly api: DropApi;
  private readonly now: () => number;
  /** The last trusted dragstart a shelf script reported (in memory: a drag takes seconds). */
  private lastDrag: {
    tabId: number;
    at: number;
    image: DraggedImage | null;
    /** When its dragend was reported; null while the drag is under way. */
    endedAt: number | null;
  } | null = null;
  /** The shelf tokens (storage.session) change one update at a time. */
  private tokenChain: Promise<unknown> = Promise.resolve();

  constructor(private readonly deps: DropDeps) {
    this.api = deps.api ?? browserDrops;
    this.now = deps.now ?? (() => Date.now());
  }

  private async pageOf(tabId: number): Promise<DropPage | null> {
    return pageOfTab(await this.api.getTab(tabId));
  }

  /** The recent dragstart of this tab, once: a later drop is not credited to it again. */
  private takeDrag(tabId: number) {
    const drag = this.lastDrag;
    if (!drag || this.now() - drag.at > DRAG_CREDIT_MS || drag.tabId !== tabId) return null;
    this.lastDrag = null;
    return drag;
  }

  /**
   * The dragstart a sidebar drop is credited to, once: the sidebar cannot tell where a drag came
   * from, so only a drag still under way (or ended a moment ago) in the active tab of the
   * sidebar's window counts. A drag given up in another window, or a tab since left, is not it.
   */
  private async sidebarDrag(windowId: unknown) {
    const drag = this.lastDrag;
    if (!drag || typeof windowId !== 'number') return null;
    const now = this.now();
    if (now - drag.at > DRAG_CREDIT_MS) return null;
    if (drag.endedAt !== null && now - drag.endedAt > DRAG_END_GRACE_MS) return null;
    const tab = await this.api.getTab(drag.tabId);
    if (!tab || tab.windowId !== windowId || tab.active !== true) return null;
    // Another drop took it, or a new drag started, while the tab was read.
    if (this.lastDrag !== drag) return null;
    this.lastDrag = null;
    const page = pageOfTab(tab);
    return page ? { page, image: drag.image } : null;
  }

  /**
   * The sidebar's drop. Results in order; the sidebar shows them. A drop from page content is
   * credited to a tab only when that tab's shelf script reported the drag's trusted dragstart and
   * the drag can be tied to it (sidebarDrag); else it has no page: no source, and no route that
   * runs in a tab.
   */
  async fromSidebar(request: DropSaveRequest): Promise<DropResult[]> {
    const drag = request.fromPage === true ? await this.sidebarDrag(request.windowId) : null;
    return this.saveAll(request.entries, request.files, drag?.page ?? null, false, drag?.image);
  }

  /** A closed tab: its shelf tokens and its drag go (tabs.onRemoved). */
  tabRemoved(tabId: number): Promise<void> {
    if (this.lastDrag?.tabId === tabId) this.lastDrag = null;
    return this.withTokens((tokens) => {
      const key = String(tabId);
      if (!(key in tokens)) return false;
      delete tokens[key];
      return true;
    }).then(
      () => undefined,
      (error) => this.deps.log.log('warn', 'drop', 'shelf_tokens_failed', errorFields(error)),
    );
  }

  /**
   * One read-modify-write of the token map at a time: two pages saying hello together both keep
   * their token. `change` returns whether it changed the map (then it is saved).
   */
  private withTokens<T>(
    change: (tokens: Record<string, string[]>) => T,
  ): Promise<{ tokens: Record<string, string[]>; result: T }> {
    const run = this.tokenChain.then(async () => {
      const tokens = await this.api.loadTokens();
      const result = change(tokens);
      if (result !== false) await this.api.saveTokens(tokens);
      return { tokens, result };
    });
    this.tokenChain = run.catch(() => undefined);
    return run;
  }

  /** The shelf's content script and frame. Every message is checked against its sender. */
  async handleShelf(request: ShelfRequest, sender: browser.runtime.MessageSender): Promise<Reply> {
    try {
      return { ok: true, value: await this.shelf(request, sender) };
    } catch (error) {
      this.deps.log.log('warn', 'drop', 'shelf_failed', {
        cmd: request.cmd,
        ...errorFields(error),
      });
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  }

  /**
   * The shelf runs only while its option is on and Firefox gives access to the page: a script
   * injected before the option went off or the access was removed gets refused.
   */
  private async allowed(url: string): Promise<void> {
    if (!(await this.api.shelfOn())) throw new Error('shelf_off');
    if (!(await this.api.hasAccess(url))) throw new Error('no_access');
  }

  /** The top frame of a web page, sent by this extension's content script. */
  private async contentPage(sender: browser.runtime.MessageSender): Promise<DropPage> {
    const tab = sender.tab;
    const url = webUrl(sender.url);
    if (sender.id !== this.api.extensionId() || tab?.id === undefined || sender.frameId !== 0) {
      throw new Error('not_a_page');
    }
    if (!url) throw new Error('not_web_page');
    await this.allowed(url);
    return {
      tabId: tab.id,
      windowId: tab.windowId ?? browser.windows.WINDOW_ID_CURRENT,
      url: webUrl(tab.url) ?? url,
      title: tab.title ?? null,
    };
  }

  /** The shelf frame of a tab, carrying a token that tab's content script gave. */
  private async framePage(
    sender: browser.runtime.MessageSender,
    token: unknown,
  ): Promise<DropPage> {
    const tab = sender.tab;
    const frameUrl = this.api.frameUrl();
    if (
      sender.id !== this.api.extensionId() ||
      tab?.id === undefined ||
      !sender.url ||
      sender.url.split('#')[0] !== frameUrl
    ) {
      throw new Error('not_the_shelf');
    }
    const { tokens } = await this.withTokens(() => false);
    if (typeof token !== 'string' || !(tokens[String(tab.id)] ?? []).includes(token)) {
      throw new Error('unknown_shelf');
    }
    const page = await this.pageOf(tab.id);
    if (!page) throw new Error('not_web_page');
    await this.allowed(page.url);
    return page;
  }

  private async shelf(request: ShelfRequest, sender: browser.runtime.MessageSender) {
    switch (request.cmd) {
      case 'shelfHello': {
        const page = await this.contentPage(sender);
        if (typeof request.token !== 'string' || !UUID.test(request.token)) {
          throw new Error('bad_token');
        }
        const token = request.token;
        await this.withTokens((tokens) => {
          const key = String(page.tabId);
          tokens[key] = [...(tokens[key] ?? []).filter((t) => t !== token), token].slice(
            -TOKENS_PER_TAB,
          );
        });
        return null;
      }
      case 'shelfDragStart': {
        const page = await this.contentPage(sender);
        const image = validImage(request.image);
        this.lastDrag = { tabId: page.tabId, at: this.now(), image, endedAt: null };
        return null;
      }
      case 'shelfDragEnd': {
        const page = await this.contentPage(sender);
        const drag = this.lastDrag;
        if (drag && drag.tabId === page.tabId && drag.endedAt === null) drag.endedAt = this.now();
        return null;
      }
      case 'shelfRelay': {
        const page = await this.framePage(sender, request.token);
        if (!RELAY_PHASES.has(request.phase)) throw new Error('bad_phase');
        await this.api.sendToTab(page.tabId, { event: 'saverShelf', phase: request.phase });
        return null;
      }
      case 'shelfDrop': {
        const page = await this.framePage(sender, request.token);
        const drag = this.takeDrag(page.tabId);
        return this.saveAll(request.entries, request.files, page, true, drag?.image);
      }
    }
  }

  private async saveAll(
    raw: unknown,
    rawFiles: unknown,
    page: DropPage | null,
    show: boolean,
    dragged: DraggedImage | null = null,
  ): Promise<DropResult[]> {
    const files = Array.isArray(rawFiles)
      ? rawFiles.filter((f): f is Blob => f instanceof Blob)
      : [];
    const all = Array.isArray(raw) ? raw : [];
    const list = all.slice(0, MAX_DROP_ENTRIES);
    const entries = list
      .map((e) => validEntry(e, files.length))
      .filter((e): e is DropEntry => e !== null)
      .map((e): DropEntry & { itemId?: string } =>
        // The image the user started the drag on: its element and srcset, under its item id.
        e.kind === 'image' && dragged && page && e.url === dragged.url
          ? { ...e, inspection: dragged.inspection ?? e.inspection, itemId: dragged.itemId }
          : e,
      );
    if (!entries.length) throw new Error('nothing_to_save');
    const out: DropResult[] = [];
    // One at a time: each save commits before the next starts, and the HUD cards come in order.
    for (const entry of entries) {
      const result = await this.saveOne(entry, files, page, show).catch((error): DropResult => {
        this.deps.log.log('warn', 'drop', 'drop_failed', {
          kind: entry.kind,
          ...errorFields(error),
        });
        return { kind: entry.kind, label: label(entry), ok: false, reason: 'failed' };
      });
      if (!result.ok && show && page) await this.showFailed(page.tabId, result);
      out.push(result);
    }
    const skipped = all.length - list.length;
    if (skipped > 0) {
      const result: DropResult = {
        kind: (all[MAX_DROP_ENTRIES] as DropEntry | undefined)?.kind ?? 'file',
        label: String(skipped),
        ok: false,
        reason: 'too_many',
      };
      this.deps.log.log('warn', 'drop', 'drop_too_many', { skipped });
      if (show && page) await this.showFailed(page.tabId, result);
      out.push(result);
    }
    return out;
  }

  private async account(): Promise<Account> {
    return (await this.deps.install()).captureTarget();
  }

  private async saveOne(
    entry: DropEntry & { itemId?: string },
    files: Blob[],
    page: DropPage | null,
    show: boolean,
  ): Promise<DropResult> {
    const base = { kind: entry.kind, label: label(entry) };
    const shown = async (
      account: Account,
      itemId: string,
      titleKey?: string,
      detailKey?: string,
    ) => {
      this.deps.log.log('info', 'drop', 'drop_saved', { kind: entry.kind, item: itemId });
      this.deps.sync();
      if (!show || !page) return;
      const saved = await this.deps.describe(account, itemId);
      void this.deps.show(page.tabId, {
        itemId,
        phase: 'saved',
        ...(titleKey ? { titleKey } : {}),
        saved: { ...saved, detailKey: detailKey ?? null },
      });
    };
    switch (entry.kind) {
      case 'file': {
        const account = await this.account();
        try {
          const saved = await saveDroppedFile(
            account,
            files[entry.index],
            entry.name,
            this.deps.files,
          );
          await shown(
            account,
            saved.itemId,
            saved.kind === 'video'
              ? 'hudVideoSaved'
              : saved.kind === 'file'
                ? 'hudFileSaved'
                : undefined,
          );
          return { ...base, ok: true, itemId: saved.itemId, fileKind: saved.kind };
        } catch (error) {
          if (error instanceof FileTooLarge) return { ...base, ok: false, reason: error.reason };
          throw error;
        }
      }
      case 'image': {
        const itemId = entry.itemId ?? uuid7();
        const account = await this.account();
        if (await account.store.row('items', itemId)) throw new Error('item_exists');
        // The page the drag came from is the image's page and its Referer; a sidebar drop from
        // the browser's UI has none, so the image's own address stands in.
        const pageUrl = page?.url ?? (urlKind(entry.url) === 'http' ? entry.url : '');
        const ctx: ClickContext = {
          itemId,
          tabId: page?.tabId ?? -1,
          windowId: page?.windowId ?? browser.windows.WINDOW_ID_CURRENT,
          frameId: 0,
          pageUrl,
          documentUrl: pageUrl,
          pageTitle: page?.title ?? null,
          srcUrl: entry.url,
          // A sidebar drop: the tab may show another page by the time a route runs in it.
          ...(show || !page ? {} : { requireDocument: page.url }),
        };
        const state = await this.deps.images.saveDropped(ctx, entry.inspection, show && !!page);
        if (state.phase === 'saved') {
          this.deps.log.log('info', 'drop', 'drop_saved', { kind: 'image', item: itemId });
          return { ...base, ok: true, itemId };
        }
        // With no page, the image's own origin is asked for (the stand-in above is not a page).
        const blocked =
          needsHostPermission(entry.url, page?.url ?? null) && !(await this.access(entry.url));
        const origins = blocked
          ? [...new Set([originPattern(entry.url), ...(page ? [originPattern(page.url)] : [])])]
          : [];
        // The item is saved with its page and the Retry notice; the file is not.
        return {
          ...base,
          ok: true,
          itemId,
          imagePending: true,
          needsAccess: blocked ? new URL(entry.url).hostname : null,
          origins,
        };
      }
      case 'video_link': {
        const account = await this.account();
        const itemId = uuid7();
        await saveVideoLink(
          account,
          { itemId, url: entry.url, title: entry.title, read: null },
          this.deps.previews,
        );
        // Its poster and title from the video page's head, by link-preview (no tab shows it).
        this.deps.previews?.startLink(account, itemId, entry.url);
        await shown(account, itemId, 'hudVideoSavedAsLink', 'hudVideoLater');
        return { ...base, ok: true, itemId };
      }
      case 'link': {
        const account = await this.account();
        const saved = await this.deps.menus.linkItem(account, entry.url, entry.title, page?.url);
        await shown(account, saved.itemId, saved.titleKey);
        return { ...base, ok: true, itemId: saved.itemId };
      }
      case 'page': {
        const install = await this.deps.install();
        const saved = await bookmarkPage(install, {
          cmd: 'bookmarkPage',
          url: entry.url,
          title: entry.title,
        });
        const account = await install.captureTarget();
        // No screenshot: the dropped tab is not the one shown. link-preview reads its head.
        if (saved.created) this.deps.previews?.startLink(account, saved.itemId, entry.url);
        await shown(account, saved.itemId, saved.created ? 'hudSavedForLater' : 'hudAlreadySaved');
        return { ...base, ok: true, itemId: saved.itemId, already: !saved.created };
      }
      case 'text': {
        const account = await this.account();
        const saved = await this.deps.menus.textItem(
          account,
          entry.text,
          page ? { url: page.url, title: page.title } : null,
        );
        await shown(account, saved.itemId, 'hudDropTextSaved');
        return { ...base, ok: true, itemId: saved.itemId };
      }
    }
  }

  private access(url: string): Promise<boolean> {
    return this.api.hasAccess(url);
  }

  private async showFailed(tabId: number, result: DropResult): Promise<void> {
    const detailKey =
      result.reason === 'video_too_large'
        ? 'hudDropVideoTooLarge'
        : result.reason === 'too_large'
          ? 'hudDropFileTooLarge'
          : result.reason === 'unreadable'
            ? 'hudDropUnreadable'
            : result.reason === 'too_many'
              ? 'hudDropTooMany'
              : 'hudSaveFailedDetail';
    await this.deps.show(tabId, {
      itemId: uuid7(),
      phase: 'failed',
      titleKey: 'hudSaveFailed',
      detailKey,
      canRetry: false,
      canScreenshot: false,
    });
  }
}
