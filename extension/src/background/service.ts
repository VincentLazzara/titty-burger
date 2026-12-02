// The event page's work: one Install read from storage on every start, sync on alarms and after
// local writes, token refresh on alarms, Realtime pulls while the page runs, and the requests of
// the options page and popup. Firefox can stop the event page at any time, so nothing here is
// kept only in memory: the account databases and storage.local hold every state.
import type { RealtimeChannel } from '@supabase/supabase-js';
import { ImageCapture } from '../acquire/capture';
import { VideoCapture } from '../acquire/video_capture';
import { HoverSave } from '../content/hover/save';
import { saveForReading, type SavedForReading } from '../content/reading/save';
import { SnipService } from '../content/snip/service';
import {
  bookmarkCollection,
  bookmarkNote,
  bookmarkPage,
  bookmarkTag,
  bookmarkUndo,
  describe as describeSaved,
} from '../popup/bookmark';
import { saveNote } from '../panel/save';
import { PickerSaver } from '../picker/save';
import { syncLabelKey } from '../status';
import { Account, NetworkError, Offline, SessionInvalid, SyncStopped } from '../sync/engine';
import { Install } from '../sync/install';
import { buildDiagnostics } from './diagnostics';
import { DropShelf } from './drop_shelf';
import { DropSaves } from './drops';
import { Feedback } from './feedback';
import { errorFields, RingLog } from './log';
import { LinkPreviews } from './link_preview';
import { isListingPage, MenuSaves } from './menu_saves';
import { AmazonVisits } from './amazon_visits';
import { REFRESH_ALARM, RefreshAlarm } from './refresh';
import { readServer, type Server, writeServer } from './server';
import type { RecentItem, Reply, Request, Settings, State } from './messages';
import { StorageLocal } from './storage';

export const SYNC_ALARM = 'saver-sync';
export const TOKEN_ALARM = 'saver-token-refresh';
const SYNC_PERIOD_MINUTES = 5;
const TOKEN_PERIOD_MINUTES = 10;
/** The alarm refreshes a token that expires within this time (tokens live 1 h). */
const REFRESH_MARGIN_SECONDS = 15 * 60;

const DEFAULT_SETTINGS: Settings = {
  hover_save_sites: null,
  min_image_px: 200,
  default_collection_id: null,
  refresh_enabled: true,
};

function platformName(): string {
  return `Firefox ${navigator.platform.startsWith('Mac') ? 'on Mac' : ''}`.trim();
}

/** The text of `last_sync_error`, which the options page shows. */
function syncError(e: unknown): string {
  if (e instanceof Offline) return 'offline';
  if (e instanceof SessionInvalid) return 'session';
  if (e instanceof SyncStopped) return e.message;
  if (e instanceof NetworkError) return 'network';
  return e instanceof Error ? e.message : String(e);
}

/** The code of `last_sync_error` for the diagnostics export: a class or a stop reason, no message. */
function syncErrorCode(e: unknown): string {
  return e instanceof Offline ||
    e instanceof SessionInvalid ||
    e instanceof SyncStopped ||
    e instanceof NetworkError
    ? syncError(e)
    : String(errorFields(e).error);
}

export class Background {
  readonly log = new RingLog(new StorageLocal());
  /** Unattended listing refresh (refresh.ts, WP-3.3). */
  readonly refresh = new RefreshAlarm(this.log);
  /** "Add to image board" and its HUD (acquire/capture.ts). */
  /** The HUD in the page, or the toolbar badge where content scripts cannot run. */
  readonly feedback = new Feedback();
  /** Website previews of page and link saves, and of old saves (link_preview.ts, WP-10.12). */
  readonly previews = new LinkPreviews({ log: this.log, sync: () => void this.sync() });
  /** The page, link and selection menus and the HUD's requests (menu_saves.ts, WP-2.14). */
  readonly menus: MenuSaves = new MenuSaves({
    install: () => this.install(),
    log: this.log,
    sync: () => void this.sync(),
    feedback: this.feedback,
    saveForReading: (tab) => this.saveForReading(tab),
    previews: this.previews,
  });
  readonly images = new ImageCapture({
    install: () => this.install(),
    log: this.log,
    sync: () => void this.sync(),
    show: (tabId, state) => this.feedback.show(tabId, state),
    describe: (account, itemId) => this.menus.describe(account, itemId),
  });
  /** "Save video" (acquire/video_capture.ts, WP-10.60). */
  readonly videos = new VideoCapture({
    install: () => this.install(),
    log: this.log,
    sync: () => void this.sync(),
    show: (tabId, state) => this.feedback.show(tabId, state),
    describe: (account, itemId) => this.menus.describe(account, itemId),
    previews: this.previews,
  });
  /** The multi-image picker's saves (picker/). */
  readonly picker = new PickerSaver({
    install: () => this.install(),
    images: this.images,
    log: this.log,
    sync: () => void this.sync(),
  });
  /** The in-page region snip (content/snip). */
  readonly snips = new SnipService({
    install: () => this.install(),
    log: this.log,
    sync: () => void this.sync(),
  });
  /** Hover-save: its content script registration and the page button saves (content/hover). */
  readonly hover = new HoverSave({
    install: () => this.install(),
    log: this.log,
    images: this.images,
    sync: () => void this.sync(),
    show: (tabId, state) => this.feedback.show(tabId, state),
    describe: (account, itemId) => this.menus.describe(account, itemId),
  });
  /** Drops on the sidebar and the in-page shelf (drops.ts, WP-10.61). */
  readonly drops = new DropSaves({
    install: () => this.install(),
    log: this.log,
    sync: () => void this.sync(),
    images: this.images,
    menus: this.menus,
    previews: this.previews,
    show: (tabId, state) => this.feedback.show(tabId, state),
    describe: (account, itemId) => this.menus.describe(account, itemId),
  });
  /** The in-page drop shelf's content script registration (drop_shelf.ts). */
  readonly shelf = new DropShelf(this.log);
  /** "Record prices when I visit saved Amazon items" (amazon_visits.ts, WP-4.7). */
  readonly visits = new AmazonVisits({
    install: () => this.install(),
    log: this.log,
    sync: () => void this.sync(),
  });
  private readonly kv = new StorageLocal();
  private installing: Promise<Install> | null = null;
  private channel: RealtimeChannel | null = null;
  private syncing: Promise<void> | null = null;
  private syncAgain = false;

  install(): Promise<Install> {
    this.installing ??= readServer(this.kv).then((server) =>
      new Install({
        supabaseUrl: server.url,
        anonKey: server.anonKey,
        fetch: (input, init) => fetch(input, init),
        now: () => Date.now(),
        online: () => navigator.onLine,
        platform: 'firefox',
        deviceName: platformName(),
        appVersion: __APP_VERSION__,
        log: this.log,
        kv: this.kv,
      }).load(),
    );
    return this.installing;
  }

  /** Points the extension at another server. Only while signed out; the databases stay. */
  private async setServer(install: Install, server: Server | null): Promise<void> {
    if (install.active) throw new Error('sign out before you change the server');
    await writeServer(this.kv, server);
    if (this.channel) {
      await install.auth.client.removeChannel(this.channel);
      this.channel = null;
    }
    this.installing = null;
    // The shelf never runs on the server's own site (drop_shelf.ts).
    void this.shelf.update();
    this.log.info('background', 'server_changed', {
      url: (await this.install()).options.supabaseUrl,
    });
  }

  async start(): Promise<void> {
    this.log.info('background', 'start', { version: __APP_VERSION__ });
    await this.ensureAlarms();
    await this.connectRealtime();
    await this.hover.update();
    await this.visits.update();
    await this.shelf.update();
  }

  async ensureAlarms(): Promise<void> {
    await this.refresh.ensure();
    if (!(await browser.alarms.get(SYNC_ALARM))) {
      browser.alarms.create(SYNC_ALARM, { periodInMinutes: SYNC_PERIOD_MINUTES });
    }
    if (!(await browser.alarms.get(TOKEN_ALARM))) {
      browser.alarms.create(TOKEN_ALARM, { periodInMinutes: TOKEN_PERIOD_MINUTES });
    }
  }

  async onAlarm(name: string): Promise<void> {
    const install = await this.install();
    if (name === TOKEN_ALARM && install.active && navigator.onLine) {
      await install.auth.refreshIfDue(REFRESH_MARGIN_SECONDS).catch((error) => {
        this.log.warn('auth', 'refresh_failed', errorFields(error));
      });
    } else if (name === SYNC_ALARM) {
      await this.sync();
      // Previews for a few old saves on hosts this browser may read (WP-10.12).
      if (install.active && navigator.onLine) {
        await this.previews.backfill(install.active).catch((error) => {
          this.log.warn('preview', 'preview_backfill_failed', errorFields(error));
        });
      }
    } else if (name === REFRESH_ALARM) {
      await this.refresh.run(install.active, () => this.sync());
    }
  }

  async onInstalled(reason: string): Promise<void> {
    this.log.info('background', 'installed', { reason });
    await this.ensureAlarms();
    if (reason === 'install') await browser.runtime.openOptionsPage();
    if (reason === 'update') {
      const install = await this.install();
      await install.active?.resumeAfterUpdate();
    }
    await this.sync();
  }

  /**
   * Push, pull and upload for the active account. One run at a time; errors go to its state. A
   * call during a run starts one more run after it, so a change saved meanwhile is pushed too.
   */
  sync(): Promise<void> {
    if (this.syncing) {
      this.syncAgain = true;
      return this.syncing;
    }
    this.syncing = this.syncOnce().finally(() => {
      this.syncing = null;
      void this.hover.update();
      if (this.syncAgain) {
        this.syncAgain = false;
        void this.sync();
      }
    });
    return this.syncing;
  }

  private async syncOnce(): Promise<void> {
    const install = await this.install();
    const account = install.active;
    if (!account) return;
    let error: string | null = null;
    let code: string | null = null;
    const started = Date.now();
    try {
      await account.sync();
      await account.upload();
      await account.store.put('last_sync_at', new Date().toISOString());
      this.log.info('sync', 'sync_finished', { account: account.userId, ms: Date.now() - started });
    } catch (e) {
      error = syncError(e);
      code = syncErrorCode(e);
      const expected =
        e instanceof Offline || e instanceof SessionInvalid || e instanceof SyncStopped;
      this.log.log(expected ? 'info' : 'warn', 'sync', 'sync_failed', {
        account: account.userId,
        ...errorFields(e),
      });
    }
    await account.store.put('last_sync_error', error);
    await account.store.put('last_sync_error_code', code);
    await this.refresh.plan(account);
    await this.log.flush();
    // Open extension pages refresh their view; no page open is not an error.
    await browser.runtime.sendMessage({ event: 'changed' }).catch(() => undefined);
  }

  /** Realtime pulls while the event page runs (02 §4). The page reconnects on its next start. */
  async connectRealtime(): Promise<void> {
    const install = await this.install();
    const client = install.auth.client;
    if (this.channel) {
      await client.removeChannel(this.channel);
      this.channel = null;
    }
    const account = install.active;
    if (!account || (await account.sessionState()) !== 'valid' || !navigator.onLine) return;
    this.channel = client
      .channel(`user:${account.userId}`, { config: { private: true } })
      .on('broadcast', { event: 'changes' }, (message: { payload?: { seq?: unknown } }) => {
        const seq = Number(message.payload?.seq);
        if (Number.isFinite(seq)) {
          void account
            .onBroadcast(seq)
            .then(() => this.hover.update())
            .catch((error) => {
              this.log.warn('realtime', 'pull_failed', errorFields(error));
            });
        }
      })
      .subscribe((status) => {
        if (status !== 'SUBSCRIBED') this.log.warn('realtime', 'channel', { status });
      });
  }

  async handle(request: Request): Promise<Reply> {
    try {
      return { ok: true, value: await this.dispatch(request) };
    } catch (error) {
      this.log.warn('request', 'failed', { cmd: request.cmd, ...errorFields(error) });
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  }

  private async dispatch(request: Request): Promise<unknown> {
    const install = await this.install();
    switch (request.cmd) {
      case 'state':
        return this.state(install);
      case 'signInPassword':
        await install.signInWithPassword(request.email, request.password);
        return this.afterSignIn();
      case 'setServer':
        await this.setServer(install, request.server);
        return this.state(await this.install());
      case 'signedIn':
        await install.adoptStoredSession();
        this.log.info('auth', 'signed_in');
        return this.afterSignIn();
      case 'signOut':
        this.log.info('auth', 'sign_out');
        await install.signOut();
        await this.connectRealtime();
        await this.hover.update();
        return this.state(install);
      case 'syncNow':
        await this.sync();
        return this.state(install);
      case 'recent':
        return this.recent(install, request.limit);
      case 'saveSettings': {
        const account = install.active;
        if (!account) throw new Error('not signed in');
        await account.write('user_settings', account.userId, request.fields);
        await this.hover.update();
        void this.sync();
        return this.state(install);
      }
      case 'exportDiagnostics':
        return JSON.stringify(
          await buildDiagnostics(install, this.log, {
            appVersion: __APP_VERSION__,
            online: navigator.onLine,
            now: Date.now,
          }),
          null,
          2,
        );
      case 'saveNote': {
        const saved = await saveNote(install, request);
        this.log.info('capture', 'note_saved', { item: saved.itemId, created: saved.created });
        void this.sync();
        return saved;
      }
      case 'saveForReading':
        return this.saveForReading(await browser.tabs.get(request.tabId));
      case 'dropSave':
        return this.drops.fromSidebar(request);
      case 'bookmarkPage': {
        if (request.tabId !== undefined && isListingPage(request.url)) {
          const tab = await browser.tabs.get(request.tabId);
          if (tab.url === request.url) {
            const listing = await this.menus.saveListingFromPopup(tab);
            return describeSaved(await install.captureTarget(), listing.itemId, listing.created);
          }
        }
        const saved = await bookmarkPage(install, request, this.previews);
        if (saved.created) this.log.info('capture', 'bookmark_saved', { item: saved.itemId });
        void this.sync();
        return saved;
      }
      case 'bookmarkUndo':
        await bookmarkUndo(install, request.itemId);
        this.log.info('capture', 'bookmark_undone', { item: request.itemId });
        void this.sync();
        return null;
      case 'bookmarkNote': {
        const saved = await bookmarkNote(install, request.itemId, request.body);
        void this.sync();
        return saved;
      }
      case 'bookmarkTag': {
        const saved = await bookmarkTag(install, request.itemId, request.tag);
        void this.sync();
        return saved;
      }
      case 'bookmarkCollection': {
        const saved = await bookmarkCollection(install, request.itemId, request.collectionId);
        void this.sync();
        return saved;
      }
      case 'pickerSave':
      case 'pickerScreenshot':
        return this.picker.handle(request);
      case 'imageRetry':
        return this.images.retry(request.itemId);
      case 'imageScreenshot':
        return this.images.screenshot(request.itemId);
      case 'imageNote':
        return this.images.note(request.itemId, request.body);
      case 'hudNote':
      case 'hudTag':
      case 'hudMove':
      case 'hudCollections':
      case 'hudCorrect':
        return this.menus.handle(request);
      case 'snipCapture':
      case 'snipOpen':
      case 'snipUpdate':
      case 'snipSave':
      case 'snipCancel':
        return this.snips.handle(request);
      case 'adoptUnassigned': {
        if (!install.active) throw new Error('not signed in');
        const count = await install.adoptUnassigned(install.active);
        void this.sync();
        return count;
      }
    }
  }

  /** "Save for reading" from the page menu or the popup (content/reading/save.ts). */
  async saveForReading(tab: browser.tabs.Tab): Promise<SavedForReading> {
    const saved = await saveForReading(await this.install(), tab, this.previews);
    this.log.info('capture', 'reading_saved', {
      item: saved.itemId,
      type: saved.type,
      snapshot: saved.snapshotId !== null,
      reason: saved.reason,
      bytes: saved.bytes,
    });
    void this.sync();
    return saved;
  }

  private async afterSignIn(): Promise<State> {
    const install = await this.install();
    // Signed-out captures join the account that signs in, without a prompt, so the first sync
    // pushes them (user decision 2026-10-16; 21 "Signed-out captures").
    if (install.active && (await install.unassignedItems()).length > 0) {
      const count = await install.adoptUnassigned(install.active);
      this.log.info('auth', 'unassigned_adopted', { account: install.active.userId, count });
    }
    await this.sync();
    await this.connectRealtime();
    return this.state(install);
  }

  private async state(install: Install): Promise<State> {
    const account = install.active;
    const unassigned = (await install.unassignedItems()).length;
    const base = {
      online: navigator.onLine,
      unassigned,
      server: await readServer(this.kv),
    };
    if (!account) {
      return {
        ...base,
        signedIn: false,
        email: null,
        userId: null,
        session: 'none',
        stopped: null,
        pending: 0,
        paused: 0,
        clockSkewSeconds: null,
        lastError: null,
        lastSyncAt: null,
        settings: DEFAULT_SETTINGS,
        collections: [],
      };
    }
    const session = await install.auth.current().catch(() => null);
    const outbox = await account.store.outbox();
    const row: Record<string, unknown> =
      (await account.store.row('user_settings', account.userId)) ?? {};
    const settings: Settings = {
      hover_save_sites: (row.hover_save_sites as Settings['hover_save_sites']) ?? null,
      min_image_px: (row.min_image_px as number | undefined) ?? DEFAULT_SETTINGS.min_image_px,
      default_collection_id: (row.default_collection_id as string | undefined) ?? null,
      refresh_enabled: (row.refresh_enabled as boolean | undefined) ?? true,
    };
    const collections = (await account.store.rows('collections'))
      .filter((c) => !c.deleted_at)
      .map((c) => ({ id: c.id, name: String(c.name ?? '') }))
      .sort((a, b) => a.name.localeCompare(b.name));
    const store = account.store;
    return {
      ...base,
      signedIn: true,
      email: session?.userId === account.userId ? session.email : null,
      userId: account.userId,
      session: await account.sessionState(),
      stopped: await store.get<string | null>('stopped', null),
      pending: outbox.filter((op) => !op.paused).length,
      paused: outbox.filter((op) => op.paused).length,
      clockSkewSeconds:
        (await store.get<number | null>('clock_skew_seconds', null)) ??
        (await store.get<number | null>('server_time_skew_seconds', null)),
      lastError: await store.get<string | null>('last_sync_error', null),
      lastSyncAt: await store.get<string | null>('last_sync_at', null),
      settings,
      collections,
    };
  }

  /** The popup's "Recent saves": the newest live items with their sync label and thumbnail. */
  private async recent(install: Install, limit: number): Promise<RecentItem[]> {
    const account: Account = await install.captureTarget();
    const items = await account.store.latest(
      'items',
      limit,
      (r) => !r.deleted_at && !r.purged_at && typeof r.type === 'string',
    );
    const out: RecentItem[] = [];
    for (const item of items) {
      const status = await account.itemStatus(item.id);
      const assets = await account.store.rowsOfItem('assets', item.id);
      const thumb = assets.find((a) => a.role === 'thumbnail' && a.state !== 'failed');
      const bytes = thumb ? await account.store.getBytes(thumb.id) : null;
      out.push({
        id: item.id,
        title: (item.title as string | null) ?? (item.source_title as string | null) ?? null,
        type: item.type as string,
        domain: (item.source_domain as string | null) ?? null,
        statusKey:
          status.content === 'arriving' && status.sync === 'synced'
            ? 'statusArriving'
            : syncLabelKey(status),
        thumbnail: bytes,
        thumbnailMime: bytes ? ((thumb!.mime as string | undefined) ?? 'image/webp') : null,
      });
    }
    return out;
  }
}
